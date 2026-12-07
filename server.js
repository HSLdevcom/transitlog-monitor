import express from "express";
import { BLOB_STORAGE_METRICS_REFRESH_SCHEDULE } from "./constants.js";
import { reportError } from "./reporter.js";
import { createScheduledImport, startScheduledImport } from "./schedule.js";
import { refreshBlobStorageMetrics } from "./blob-storage-metrics.js";

createScheduledImport("refreshBlobStorageMetrics", BLOB_STORAGE_METRICS_REFRESH_SCHEDULE, async (onComplete = () => {}) => {
  try {
    await refreshBlobStorageMetrics();
  } catch (error) {
    const message = `Error refreshing blob storage metrics: ${error.message}`;
    console.error(message);
    try {
      await reportError(message);
    } catch (reportingError) {
      console.error(`Error reporting blob storage metrics failure: ${reportingError.message}`);
    }
  } finally {
    onComplete();
  }
});

export const server = () => {
  const app = express();
  app.use(express.urlencoded({ extended: true }));

  app.listen(9000, () => {
    console.log(`Server is listening on port 9000`);
  });
};
startScheduledImport("refreshBlobStorageMetrics");
server();