-- liquibase formatted sql

-- changeset iqb:693-bundle-aggregation
-- comment: Remember which responses of this bundle case were skipped during aggregation.
ALTER TABLE public.coding_job_unit ADD COLUMN aggregated_bundle_response_ids integer[];
-- rollback ALTER TABLE public.coding_job_unit DROP COLUMN aggregated_bundle_response_ids;
