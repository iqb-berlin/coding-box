import {
  BadRequestException, ForbiddenException, Injectable, Logger
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager, In, IsNull, Not,
  Repository
} from 'typeorm';
import { toTrainingBundle, toTrainingCoder, toTrainingVariable } from './training-selection-entities.util';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { CoderTrainingBundle } from '../../entities/coder-training-bundle.entity';
import { CoderTrainingCoder } from '../../entities/coder-training-coder.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import { CoderTrainingVariable } from '../../entities/coder-training-variable.entity';
import type { CreateCoderTrainingRequest, UpdateCoderTrainingRequest } from '../../../../../../../api-dto/request-contracts';
import { needsNewTrainingJobs, TrainingJobPlan } from './training-job-plan';
import { CoderTraining } from '../../entities/coder-training.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CaseOrderingMode, JobDefinitionVariable, JobDefinitionVariableBundle } from '../../entities/job-definition.entity';
import { assertCodingResourceCreation, assertCodingResourceMutation } from '../shared/coding-ownership.policy';
import { lockWorkspaceTestResultsMutationInTransaction, withWorkspaceTestResultsMutationTransaction } from '../shared/workspace-test-results-lock.util';
import { coderTrainingRelations, makeTrainingVariableKey } from './coder-training.util';
import { BundleAggregationExclusions } from './bundle-aggregation';
import { CoderTrainingSamplingService } from './coder-training-sampling.service';
import { CoderTrainingSelectionService } from './coder-training-selection.service';
import { CoderTrainingResponse, TrainingJob, TrainingPackage } from './coder-training.types';
import { CodingJobService } from './coding-job.service';
import {
  MissingsProfilesService
} from './missings-profiles.service';

interface TrainingAssignments {
  coders: CreateCoderTrainingRequest['selectedCoders'];
  variables: JobDefinitionVariable[];
  bundles: JobDefinitionVariableBundle[];
}

interface BundleMapping {
  id: number;
  ordering: CaseOrderingMode | null;
}

@Injectable()
export class CoderTrainingMutationService {
  private readonly logger = new Logger('CoderTrainingService');

  constructor(
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    @InjectRepository(CoderTraining)
    private coderTrainingRepository: Repository<CoderTraining>,
    @InjectRepository(CoderTrainingDiscussionResult)
    private coderTrainingDiscussionResultRepository: Repository<CoderTrainingDiscussionResult>,
    private codingJobService: CodingJobService,
    private missingsProfilesService: MissingsProfilesService,
    private readonly selection: CoderTrainingSelectionService,
    private readonly sampling: CoderTrainingSamplingService
  ) {}

  private async hasCodingProgressForJobs(jobIds: number[]): Promise<boolean> {
    const distinctJobIds = [...new Set(jobIds.filter(jobId => Number.isInteger(jobId) && jobId > 0))];
    if (distinctJobIds.length === 0) {
      return false;
    }

    const codedUnits = await this.codingJobUnitRepository.count({
      where: [
        { coding_job_id: In(distinctJobIds), code: Not(IsNull()) },
        { coding_job_id: In(distinctJobIds), score: Not(IsNull()) },
        { coding_job_id: In(distinctJobIds), notes: Not(IsNull()) },
        { coding_job_id: In(distinctJobIds), coding_issue_option: Not(IsNull()) },
        { coding_job_id: In(distinctJobIds), supervisor_comment: Not(IsNull()) }
      ]
    });

    return codedUnits > 0;
  }

  private async hasDiscussionResultsForTraining(workspaceId: number, trainingId: number): Promise<boolean> {
    const discussionResults = await this.coderTrainingDiscussionResultRepository.count({
      where: {
        workspace_id: workspaceId,
        training_id: trainingId
      }
    });

    return discussionResults > 0;
  }

  async createCoderTrainingJobs(
    workspaceId: number,
    request: CreateCoderTrainingRequest,
    actorUserId?: number
  ): Promise<{ success: boolean; jobsCreated: number; message: string; jobs: TrainingJob[]; trainingId?: number }> {
    await assertCodingResourceCreation(this.coderTrainingRepository.manager, workspaceId, actorUserId);
    try {
      return await withWorkspaceTestResultsMutationTransaction(this.coderTrainingRepository.manager, async manager => {
        await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
        const creatorUserId = await assertCodingResourceCreation(manager, workspaceId, actorUserId);
        const {
          selectedCoders, variableConfigs, assignedVariables, assignedVariableBundles = [],
          trainingLabel, missingsProfileId, caseOrderingMode, caseSelectionMode, referenceTrainingIds,
          referenceMode, showScore, allowComments, suppressGeneralInstructions
        } = request;
        const coderTrainingRepository = manager.getRepository(CoderTraining);
        this.logger.log(`Creating coder training jobs for workspace ${workspaceId} with ${selectedCoders.length} coders and label '${trainingLabel}'`);
        await this.codingJobService.assertCodersCanCodeInWorkspace(
          selectedCoders.map(coder => coder.id),
          workspaceId,
          manager
        );
        const resolvedMissingsProfileId = await this.missingsProfilesService.resolveMissingsProfileId(
          workspaceId,
          missingsProfileId,
          manager
        );
        const trainingVariableSelections = await this.selection.buildTrainingVariableSelections(
          workspaceId,
          variableConfigs,
          assignedVariables || [],
          assignedVariableBundles
        );

        const coderTraining = new CoderTraining();
        coderTraining.workspace_id = workspaceId;
        coderTraining.creatorUserId = creatorUserId;
        coderTraining.label = trainingLabel;
        coderTraining.case_ordering_mode = caseOrderingMode || 'continuous';
        coderTraining.case_selection_mode = caseSelectionMode ?? 'oldest_first';
        coderTraining.reference_training_ids = referenceTrainingIds?.length ? referenceTrainingIds : null;
        coderTraining.reference_mode = referenceMode ?? null;
        coderTraining.show_score = showScore ?? false;
        coderTraining.allow_comments = allowComments ?? true;
        coderTraining.suppress_general_instructions = suppressGeneralInstructions ?? false;
        coderTraining.created_at = new Date();
        coderTraining.updated_at = new Date();

        const savedTraining = await coderTrainingRepository.save(coderTraining);
        const jobs = await this.createJobs(manager, savedTraining, {
          coders: selectedCoders, variables: trainingVariableSelections, bundles: assignedVariableBundles
        }, resolvedMissingsProfileId, referenceTrainingIds);
        const jobsCreated = jobs.length;
        const message = `Successfully created ${jobsCreated} coder training jobs`;
        this.logger.log(message);
        return {
          success: true,
          jobsCreated,
          message,
          jobs,
          trainingId: savedTraining.id
        };
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const errorMessage = `Error creating coder training jobs: ${getErrorMessage(error)}`;
      this.logger.error(errorMessage, getErrorStack(error));
      return {
        success: false,
        jobsCreated: 0,
        message: errorMessage,
        jobs: []
      };
    }
  }

  async updateCoderTraining(
    workspaceId: number,
    trainingId: number,
    request: UpdateCoderTrainingRequest,
    actorUserId?: number
  ): Promise<{ success: boolean; message: string; jobsCreated?: number; jobs?: TrainingJob[] }> {
    await assertCodingResourceMutation(this.coderTrainingRepository.manager, workspaceId, 'training', trainingId, actorUserId);
    try {
      return await withWorkspaceTestResultsMutationTransaction(this.coderTrainingRepository.manager, async manager => {
        await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
        await assertCodingResourceMutation(manager, workspaceId, 'training', trainingId, actorUserId);
        const coderTrainingRepository = manager.getRepository(CoderTraining);
        const { selectedCoders, label: trainingLabel } = request;
        this.logger.log(`Updating coder training ${trainingId} in workspace ${workspaceId}`);
        await this.codingJobService.assertCodersCanCodeInWorkspace(
          selectedCoders.map(coder => coder.id),
          workspaceId,
          manager
        );

        const training = await coderTrainingRepository.findOne({
          where: { id: trainingId, workspace_id: workspaceId },
          relations: coderTrainingRelations
        });

        if (!training) {
          return { success: false, message: 'Training nicht gefunden' };
        }

        for (const job of training.codingJobs || []) {
          await assertCodingResourceMutation(manager, workspaceId, 'job', job.id, actorUserId);
        }

        const { assignments, next, recreate } = await this.planUpdate(manager, workspaceId, training, request);
        if (recreate) {
          const jobIds = (training.codingJobs || []).map(job => job.id);
          const [hasCodingProgress, hasDiscussionResults] = await Promise.all([
            this.hasCodingProgressForJobs(jobIds),
            this.hasDiscussionResultsForTraining(workspaceId, trainingId)
          ]);
          if (hasCodingProgress || hasDiscussionResults) {
            return {
              success: false,
              message: 'Die Schulung wurde bereits bearbeitet. Änderungen an Fallauswahl, Fallreihenfolge, Referenzen, Missing-Profil, Kodierern oder Variablen würden bestehende Kodierungen löschen.'
            };
          }
        }
        training.label = trainingLabel;
        training.case_ordering_mode = next.ordering;
        training.case_selection_mode = next.selection;
        training.reference_training_ids = next.referenceIds.length ? next.referenceIds : null;
        training.reference_mode = next.referenceMode;
        training.show_score = request.showScore ?? training.show_score ?? false;
        training.allow_comments = request.allowComments ?? training.allow_comments ?? true;
        training.suppress_general_instructions = request.suppressGeneralInstructions ?? training.suppress_general_instructions ?? false;
        training.updated_at = new Date();
        await coderTrainingRepository.save(training);

        if (recreate) {
          await this.removeAssignments(manager, training);
          const jobs = await this.createJobs(manager, training, assignments, next.profileId, next.referenceIds);
          return {
            success: true,
            message: 'Training erfolgreich aktualisiert und neue Kodierungsaufträge erstellt',
            jobsCreated: jobs.length,
            jobs
          };
        }

        for (const job of training.codingJobs || []) {
          job.showScore = training.show_score;
          job.allowComments = training.allow_comments;
          job.suppressGeneralInstructions = training.suppress_general_instructions;
          await manager.getRepository(CodingJob).save(job);
        }

        return { success: true, message: 'Training erfolgreich aktualisiert' };
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      this.logger.error(`Error updating coder training: ${getErrorMessage(error)}`, getErrorStack(error));
      return { success: false, message: `Fehler beim Aktualisieren des Trainings: ${getErrorMessage(error)}` };
    }
  }

  private async resolveUpdateProfile(
    manager: EntityManager, workspaceId: number, training: CoderTraining, missingsProfileId?: number
  ) {
    const resolvedCurrentProfileIds = await Promise.all((training.codingJobs || [])
      .map(job => this.missingsProfilesService.resolveMissingsProfileId(
        workspaceId,
        job.missings_profile_id,
        manager
      )));
    const currentProfileKeys = new Set(resolvedCurrentProfileIds);
    const hasConflictingCurrentMissingsProfiles = currentProfileKeys.size > 1;
    if (hasConflictingCurrentMissingsProfiles && missingsProfileId === undefined) {
      throw new BadRequestException(`Conflicting missing profiles for training ${training.id}`);
    }
    const currentMissingsProfileId = currentProfileKeys.size === 1 ?
      Array.from(currentProfileKeys)[0] :
      null;
    const resolvedCurrentMissingsProfileId = await this.missingsProfilesService.resolveMissingsProfileId(
      workspaceId,
      currentMissingsProfileId,
      manager
    );
    const resolvedMissingsProfileId = missingsProfileId !== undefined ?
      await this.missingsProfilesService.resolveMissingsProfileId(workspaceId, missingsProfileId, manager) :
      resolvedCurrentMissingsProfileId;
    return { hasConflictingCurrentMissingsProfiles, resolvedCurrentMissingsProfileId, resolvedMissingsProfileId };
  }

  private async planUpdate(
    manager: EntityManager, workspaceId: number, training: CoderTraining, request: UpdateCoderTrainingRequest
  ) {
    const {
      missingsProfileId, variableConfigs, assignedVariables, assignedVariableBundles
    } = request;
    const profile = await this.resolveUpdateProfile(manager, workspaceId, training, missingsProfileId);
    const currentAssignedVariables = this.selection.mapTrainingVariables(training.variables || []);
    const currentBundles = this.selection.mapTrainingBundles(training.bundles || [], currentAssignedVariables);
    const current: TrainingJobPlan = {
      coderIds: training.coders?.map(coder => coder.user_id) ?? [],
      variables: await this.selection.buildTrainingVariableSelections(workspaceId, [], currentAssignedVariables, currentBundles),
      bundles: currentBundles,
      ordering: training.case_ordering_mode || 'continuous',
      selection: training.case_selection_mode || 'oldest_first',
      referenceIds: training.reference_training_ids ?? [],
      referenceMode: training.reference_mode ?? null,
      profileId: profile.resolvedCurrentMissingsProfileId
    };
    const bundles = assignedVariableBundles ?? currentBundles;
    const variables = await this.selection.buildTrainingVariableSelections(
      workspaceId, variableConfigs, assignedVariables ?? currentAssignedVariables, bundles
    );
    const referenceIds = request.referenceTrainingIds ?? current.referenceIds;
    const next: TrainingJobPlan = {
      coderIds: request.selectedCoders.map(coder => coder.id),
      variables,
      bundles,
      ordering: request.caseOrderingMode ?? current.ordering,
      selection: request.caseSelectionMode ?? current.selection,
      referenceIds,
      referenceMode: referenceIds.length ? request.referenceMode ?? current.referenceMode : null,
      profileId: profile.resolvedMissingsProfileId
    };
    return {
      assignments: { coders: request.selectedCoders, variables, bundles },
      next,
      recreate: profile.hasConflictingCurrentMissingsProfiles || needsNewTrainingJobs(current, next)
    };
  }

  private async removeAssignments(manager: EntityManager, training: CoderTraining): Promise<void> {
    const where = { coder_training_id: training.id };
    await manager.getRepository(CoderTrainingVariable).delete(where);
    await manager.getRepository(CoderTrainingBundle).delete(where);
    await manager.getRepository(CoderTrainingCoder).delete(where);
    for (const job of training.codingJobs || []) {
      await manager.getRepository(CodingJobUnit).delete({ coding_job_id: job.id });
      await manager.getRepository(CodingJobVariable).delete({ coding_job_id: job.id });
      await manager.getRepository(CodingJobCoder).delete({ coding_job_id: job.id });
      await manager.getRepository(CodingJob).delete(job.id);
    }
  }

  private async createJobs(
    manager: EntityManager, training: CoderTraining, assignments: TrainingAssignments,
    profileId: number, referenceTrainingIds?: number[]
  ): Promise<TrainingJob[]> {
    const { variables, bundles, coders } = assignments;
    const { id, workspace_id: workspaceId } = training;
    await manager.getRepository(CoderTrainingVariable).save(variables.map(toTrainingVariable.bind(null, id)), { chunk: 500 });
    await manager.getRepository(CoderTrainingBundle).save(bundles.map(toTrainingBundle.bind(null, id)), { chunk: 500 });
    await manager.getRepository(CoderTrainingCoder).save(coders.map(toTrainingCoder.bind(null, id)), { chunk: 500 });

    const mapping = await this.getBundleMapping(workspaceId, bundles);
    const exclusions = new BundleAggregationExclusions();
    const onAggregated = (response: CoderTrainingResponse) => {
      const bundle = mapping.get(makeTrainingVariableKey(response.unitName, response.variableId));
      exclusions.add(bundle?.id, response, response.responseId);
    };
    const packages = await this.selection.generateCoderTrainingPackages(
      workspaceId, coders, this.selection.mapTrainingVariableSelectionsToConfigs(variables), {
        caseSelectionMode: training.case_selection_mode,
        referenceTrainingIds,
        referenceMode: training.reference_mode ?? undefined,
        ...(bundles.length ? { assignedVariableBundles: bundles, onAggregated } : {})
      }
    );
    const jobs: TrainingJob[] = [];
    for (const pkg of packages) {
      const job = new CodingJob();
      job.creatorUserId = training.creatorUserId ?? null;
      job.name = `${training.label}-${pkg.coderName}`;
      job.workspace_id = workspaceId;
      // Keep the same empty description for new and rebuilt training jobs in the jobs API.
      job.description = '';
      job.training_id = id;
      job.missings_profile_id = profileId;
      job.case_ordering_mode = training.case_ordering_mode;
      job.showScore = training.show_score;
      job.allowComments = training.allow_comments;
      job.suppressGeneralInstructions = training.suppress_general_instructions;
      job.created_at = new Date();
      job.updated_at = new Date();

      const { id: jobId } = await manager.getRepository(CodingJob).save(job);
      await this.saveJobCases(manager, jobId, training, pkg, mapping, exclusions);
      jobs.push({
        coderId: pkg.coderId, coderName: pkg.coderName, jobId, jobName: job.name
      });
    }
    return jobs;
  }

  private async getBundleMapping(workspaceId: number, bundles: JobDefinitionVariableBundle[]) {
    const mapping = new Map<string, BundleMapping>();
    if (!bundles.length) return mapping;
    const ids = this.selection.getValidatedBundleIds(bundles);
    if (!ids.length) return mapping;
    const fetched = await this.selection.getWorkspaceVariableBundlesById(workspaceId, ids);
    for (const bundle of fetched.values()) {
      const ordering = bundles.find(b => b.id === bundle.id)?.caseOrderingMode ?? null;
      for (const v of bundle.variables ?? []) {
        mapping.set(makeTrainingVariableKey(v.unitName, v.variableId), { id: bundle.id, ordering });
      }
    }
    return mapping;
  }

  private async saveJobCases(
    manager: EntityManager, jobId: number, training: CoderTraining, pkg: TrainingPackage,
    mapping: Map<string, BundleMapping>, exclusions: BundleAggregationExclusions
  ): Promise<void> {
    const coder = new CodingJobCoder();
    coder.coding_job_id = jobId;
    coder.user_id = pkg.coderId;
    await manager.getRepository(CodingJobCoder).save(coder);

    const bundles = new Set<number>();
    const variables = new Set<string>();
    const alternating: CoderTrainingResponse[] = [];
    const continuous: CoderTrainingResponse[] = [];
    for (const response of pkg.responses) {
      const key = makeTrainingVariableKey(response.unitName, response.variableId);
      const bundle = mapping.get(key);
      if (bundle && !bundles.has(bundle.id)) {
        const assignment = new CodingJobVariableBundle();
        assignment.coding_job_id = jobId;
        assignment.variable_bundle_id = bundle.id;
        assignment.case_ordering_mode = bundle.ordering;
        await manager.getRepository(CodingJobVariableBundle).save(assignment);
        bundles.add(bundle.id);
      }
      if (!variables.has(key)) {
        const variable = new CodingJobVariable();
        variable.coding_job_id = jobId;
        variable.variable_id = response.variableId;
        variable.unit_name = response.unitName;
        await manager.getRepository(CodingJobVariable).save(variable);
        variables.add(key);
      }
      const mode = bundle?.ordering ?? training.case_ordering_mode;
      if (mode === 'alternating') alternating.push(response);
      else continuous.push(response);
    }

    const sortedResponses = [
      ...this.sampling.sortTrainingResponses(alternating, 'alternating'),
      ...this.sampling.sortTrainingResponses(continuous, 'continuous')
    ];
    const codingJobUnits: CodingJobUnit[] = sortedResponses.map(response => {
      const codingJobUnit = new CodingJobUnit();
      codingJobUnit.coding_job_id = jobId;
      codingJobUnit.workspace_id = training.workspace_id;
      codingJobUnit.response_id = response.responseId;
      codingJobUnit.unit_name = response.unitName;
      codingJobUnit.unit_alias = response.unitAlias || null;
      codingJobUnit.variable_id = response.variableId;
      codingJobUnit.variable_anchor = response.variableId; // Same as variable_id
      codingJobUnit.booklet_name = response.bookletName;
      codingJobUnit.person_login = response.personLogin;
      codingJobUnit.person_code = response.personCode;
      codingJobUnit.person_group = response.personGroup;
      codingJobUnit.is_open = true;
      const bundleId = mapping.get(makeTrainingVariableKey(response.unitName, response.variableId))?.id;
      codingJobUnit.variable_bundle_id = bundleId ?? null;
      codingJobUnit.aggregated_bundle_response_ids = exclusions.get(bundleId, response);
      return codingJobUnit;
    });
    await manager.getRepository(CodingJobUnit).save(codingJobUnits);
  }

  async updateCoderTrainingLabel(workspaceId: number, trainingId: number, newLabel: string,
                                 actorUserId?: number): Promise<{ success: boolean; message: string }> {
    await assertCodingResourceMutation(this.coderTrainingRepository.manager, workspaceId, 'training', trainingId, actorUserId);
    try {
      return await withWorkspaceTestResultsMutationTransaction(this.coderTrainingRepository.manager, async manager => {
        await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
        await assertCodingResourceMutation(manager, workspaceId, 'training', trainingId, actorUserId);
        const coderTrainingRepository = manager.getRepository(CoderTraining);

        this.logger.log(`Updating coder training ${trainingId} label to "${newLabel}" in workspace ${workspaceId}`);

        const training = await coderTrainingRepository.findOne({
          where: {
            id: trainingId,
            workspace_id: workspaceId
          }
        });

        if (!training) {
          return {
            success: false,
            message: `Coder training with ID ${trainingId} not found in workspace ${workspaceId}`
          };
        }

        training.label = newLabel;
        training.updated_at = new Date();

        await coderTrainingRepository.save(training);
        this.logger.log(`Updated coder training ${trainingId} label to "${newLabel}"`);

        return {
          success: true,
          message: `Successfully updated coder training label to "${newLabel}"`
        };
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const errorMessage = `Error updating coder training label: ${getErrorMessage(error)}`;
      this.logger.error(errorMessage, getErrorStack(error));
      return {
        success: false,
        message: errorMessage
      };
    }
  }

  async deleteCoderTraining(workspaceId: number, trainingId: number,
                            actorUserId?: number): Promise<{ success: boolean; message: string }> {
    await assertCodingResourceMutation(this.coderTrainingRepository.manager, workspaceId, 'training', trainingId, actorUserId);
    try {
      return await withWorkspaceTestResultsMutationTransaction(this.coderTrainingRepository.manager, async manager => {
        await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
        await assertCodingResourceMutation(manager, workspaceId, 'training', trainingId, actorUserId);
        const coderTrainingRepository = manager.getRepository(CoderTraining);
        const codingJobRepository = manager.getRepository(CodingJob);
        const codingJobUnitRepository = manager.getRepository(CodingJobUnit);
        const codingJobVariableRepository = manager.getRepository(CodingJobVariable);
        const codingJobCoderRepository = manager.getRepository(CodingJobCoder);

        this.logger.log(`Deleting coder training ${trainingId} in workspace ${workspaceId}`);

        const training = await coderTrainingRepository.findOne({
          where: {
            id: trainingId,
            workspace_id: workspaceId
          },
          relations: { codingJobs: { codingJobUnits: true } }
        });

        if (!training) {
          return {
            success: false,
            message: `Coder training with ID ${trainingId} not found in workspace ${workspaceId}`
          };
        }

        for (const job of training.codingJobs || []) {
          await assertCodingResourceMutation(manager, workspaceId, 'job', job.id, actorUserId);
        }

        for (const job of training.codingJobs || []) {
          await codingJobUnitRepository.delete({ coding_job_id: job.id });
          this.logger.log(`Deleted ${job.codingJobUnits?.length || 0} coding job units for job ${job.id}`);
        }

        for (const job of training.codingJobs || []) {
          await codingJobVariableRepository.delete({ coding_job_id: job.id });
          this.logger.log(`Deleted coding job variables for job ${job.id}`);
        }

        for (const job of training.codingJobs || []) {
          await codingJobCoderRepository.delete({ coding_job_id: job.id });
          this.logger.log(`Deleted coding job coders for job ${job.id}`);
        }

        const jobsDeleted = training.codingJobs?.length || 0;
        if (jobsDeleted > 0) {
          await codingJobRepository.delete({ training_id: trainingId });
          this.logger.log(`Deleted ${jobsDeleted} coding jobs for training ${trainingId}`);
        }

        await coderTrainingRepository.delete(trainingId);
        this.logger.log(`Deleted coder training ${trainingId}`);

        return {
          success: true,
          message: `Successfully deleted coder training "${training.label}" with ${jobsDeleted} associated jobs`
        };
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const errorMessage = `Error deleting coder training: ${getErrorMessage(error)}`;
      this.logger.error(errorMessage, getErrorStack(error));
      return {
        success: false,
        message: errorMessage
      };
    }
  }
}
