import {
  JoinColumn, ManyToOne,
  Column, Entity, Index, PrimaryGeneratedColumn, Unique, OneToMany
} from 'typeorm';
import type { Relation } from 'typeorm';
import Workspace from './workspace.entity';
import { TcMergeBooklet } from '../services/shared';
// eslint-disable-next-line import/no-cycle
import { Booklet } from './booklet.entity';

@Entity()
@Unique('persons_pk', ['code', 'group', 'login', 'workspace_id'])
@Index(['workspace_id', 'code']) // Composite index for common query patterns
@Index(['workspace_id', 'group']) // Composite index for filtering by group within workspace
@Index(['login', 'code', 'workspace_id']) // Composite index for findUnitResponse query
@Index(['workspace_id', 'consider']) // Composite index for counts and basic filtering

class Persons {
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'workspace_id' })
  workspace?: Relation<Workspace>;

  @PrimaryGeneratedColumn()
  id!: number;

  @Index()
  @Column({ type: 'varchar' })
  login!: string;

  @Index()
  @Column({ type: 'varchar' })
  code!: string;

  @Index()
  @Column({ type: 'varchar' })
  group!: string;

  @Index()
  @Column({ type: 'integer' })
  workspace_id!: number;

  @Column({ type: 'timestamp' })
  uploaded_at!: Date;

  @Column({ type: 'jsonb', nullable: true })
  booklets: TcMergeBooklet[] | null;

  @Column({ type: 'varchar', nullable: true })
  source!: string | null;

  @Column({ type: 'boolean', default: true })
  consider!: boolean;

  // Add explicit relationship to Booklet entity
  @OneToMany(() => Booklet, booklet => booklet.person, {
    // Cascade operations to booklets when person is modified
    cascade: true
  })
  booklets_relation!: Booklet[];
}

export default Persons;
