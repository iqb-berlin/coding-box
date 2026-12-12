import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn
} from 'typeorm';

@Entity()
class Workspace {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number = 0;

  // Maintained by the file_upload trigger, never by workspace edits.
  @Column({
    type: 'bigint', select: false, insert: false, update: false, default: 0
  })
  file_metadata_revision?: string;

  @Index()
  @Column({ type: 'varchar' })
  name: string = '';

  @Column({
    type: 'jsonb',
    nullable: true
  })
  settings: object | null = {};
}

export default Workspace;
