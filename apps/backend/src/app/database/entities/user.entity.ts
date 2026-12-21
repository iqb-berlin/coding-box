import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn
} from 'typeorm';

@Entity()
class User {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number;

  @Index()
  @Column({ type: 'varchar' })
  identity: string;

  @Column({ type: 'varchar' })
  issuer: string;

  @Column({ type: 'boolean' })
  isAdmin: boolean; // Explicit local grant only.

  @Column({ name: 'provider_admin_until', type: 'timestamptz', nullable: true })
  providerAdminUntil?: Date | null;

  @Column({ name: 'provider_issued_at', type: 'integer', nullable: true })
  providerIssuedAt?: number | null;

  @Column({ name: 'session_version', type: 'integer', default: 0 })
  sessionVersion?: number;

  @Column({ name: 'admin_review_required', type: 'boolean', default: false })
  adminReviewRequired?: boolean;

  @Column({ type: 'varchar' })
  username: string;

  @Column({ name: 'first_name', type: 'varchar', nullable: true })
  firstName?: string | null;

  @Column({ name: 'last_name', type: 'varchar', nullable: true })
  lastName?: string | null;
}

export default User;
