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
