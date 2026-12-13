import { BadRequestException } from '@nestjs/common';
import type { JobDefinition, JobDefinitionCoderConfig } from '../../entities/job-definition.entity';

type CoderAssignmentInput = {
  assignedCoders?: number[];
  assignedCoderConfigs?: JobDefinitionCoderConfig[];
};

export type ResolvedCoderAssignments = {
  assignedCoders: number[];
  assignedCoderConfigs: JobDefinitionCoderConfig[];
};

export const DEFAULT_CODER_CAPACITY_PERCENT = 100;
const MIN_CODER_CAPACITY_PERCENT = 10;
const MAX_CODER_CAPACITY_PERCENT = 300;

function normalizeCoderConfigs(
  configs: JobDefinitionCoderConfig[] = []
): ResolvedCoderAssignments {
  const assignedCoders: number[] = [];
  const assignedCoderConfigs: JobDefinitionCoderConfig[] = [];
  const seenCoderIds = new Set<number>();

  configs.forEach(config => {
    const coderId = Number(config.coderId);
    const capacityPercent = Number(config.capacityPercent);

    if (!Number.isInteger(coderId) || coderId < 1) {
      throw new BadRequestException('assignedCoderConfigs.coderId must be a positive integer.');
    }

    if (seenCoderIds.has(coderId)) {
      throw new BadRequestException(`Duplicate coder ID in assignedCoderConfigs: ${coderId}`);
    }

    if (
      !Number.isFinite(capacityPercent) ||
      capacityPercent < MIN_CODER_CAPACITY_PERCENT ||
      capacityPercent > MAX_CODER_CAPACITY_PERCENT
    ) {
      throw new BadRequestException(
        `assignedCoderConfigs.capacityPercent must be between ${MIN_CODER_CAPACITY_PERCENT} and ${MAX_CODER_CAPACITY_PERCENT}.`
      );
    }

    seenCoderIds.add(coderId);
    assignedCoders.push(coderId);
    assignedCoderConfigs.push({
      coderId,
      capacityPercent
    });
  });

  return {
    assignedCoders,
    assignedCoderConfigs
  };
}

function buildCoderAssignmentsFromIds(
  coderIds: number[] = [],
  existingConfigs: JobDefinitionCoderConfig[] = []
): ResolvedCoderAssignments {
  const existingCapacityByCoderId = new Map(
    normalizeCoderConfigs(existingConfigs).assignedCoderConfigs
      .map(config => [config.coderId, config.capacityPercent])
  );

  return normalizeCoderConfigs(
    coderIds.map(coderId => ({
      coderId: Number(coderId),
      capacityPercent: existingCapacityByCoderId.get(Number(coderId)) ??
        DEFAULT_CODER_CAPACITY_PERCENT
    }))
  );
}

export function getStoredCoderAssignments(jobDefinition: JobDefinition): ResolvedCoderAssignments {
  if (jobDefinition.assigned_coder_configs !== undefined && jobDefinition.assigned_coder_configs !== null) {
    return normalizeCoderConfigs(jobDefinition.assigned_coder_configs || []);
  }

  return buildCoderAssignmentsFromIds(jobDefinition.assigned_coders || []);
}

export function resolveCoderAssignments(
  input: CoderAssignmentInput,
  existingAssignments?: ResolvedCoderAssignments
): ResolvedCoderAssignments {
  if (input.assignedCoderConfigs !== undefined) {
    return normalizeCoderConfigs(input.assignedCoderConfigs || []);
  }

  if (input.assignedCoders !== undefined) {
    return buildCoderAssignmentsFromIds(
      input.assignedCoders || [],
      existingAssignments?.assignedCoderConfigs || []
    );
  }

  if (existingAssignments) {
    return existingAssignments;
  }

  return buildCoderAssignmentsFromIds([]);
}
