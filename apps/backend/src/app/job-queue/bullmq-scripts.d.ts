// BullMQ publishes the same scripts in both module formats, with declarations in esm only.
declare module 'bullmq/dist/cjs/scripts/index.js' {
  export { removeJob } from 'bullmq/dist/esm/scripts';
}
