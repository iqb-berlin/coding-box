import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index
} from 'typeorm';
import type { Relation } from 'typeorm';
import Workspace from './workspace.entity';
// eslint-disable-next-line import/no-cycle
import { CodingJob } from './coding-job.entity';

import { ResponseEntity } from './response.entity';

/**
 * Entity for coding job units (responses that need to be coded for a job)
 */
@Entity({ name: 'coding_job_unit' })
@Index(['workspace_id', 'response_id'])
@Index(['response_id', 'code'])
export class CodingJobUnit {
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace?: Relation<Workspace>;

  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  coding_job_id: number;

  @Index()
  @Column({ type: 'integer', nullable: true })
  workspace_id: number | null;

  @Index()
  @Column()
  response_id: number;

  @Column()
  unit_name: string;

  @Column({ type: 'varchar', nullable: true })
  unit_alias: string | null;

  @Column()
  variable_id: string;

  @Column()
  variable_anchor: string;

  @Column({ type: 'integer', nullable: true })
  variable_bundle_id: number | null;

  // Selection metadata, only read when constructing the bundle context.
  @Column({
    type: 'integer', array: true, nullable: true, select: false
  })
  aggregated_bundle_response_ids?: number[] | null;

  @Column()
  booklet_name: string;

  @Column()
  person_login: string;

  @Column()
  person_code: string;

  @Column()
  person_group: string;

  @Column({ type: 'integer', nullable: true })
  code: number | null;

  @Column({ type: 'integer', nullable: true })
  score: number | null;

  @Column({ default: false })
  is_open: boolean;

  @Column({ nullable: true, type: 'text' })
  notes: string | null;

  @Column({ nullable: true, type: 'text' })
  supervisor_comment: string | null;

  @Column({ type: 'integer', nullable: true })
  coding_issue_option: number | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => CodingJob)
  @JoinColumn({ name: 'coding_job_id' })
  coding_job: Relation<CodingJob>;

  @ManyToOne(() => ResponseEntity)
  @JoinColumn({ name: 'response_id' })
  response: Relation<ResponseEntity>;
}
