import {commandFailure, readPassword, taskProgress} from "../utils/command-task.js";
import {observe} from "../utils/limits.js";

export default {
    contract: {
        label: "Restore configuration backup",
        description: "Validates an encrypted backup and replaces the selected Preferences or Vault databases.",
        execute: {
            parameters: [
                {name: "file", type: "any", required: true, description: "Encrypted backup File or Blob."},
                {name: "resources", type: "array", required: true},
                {name: "takePassword", type: "function", required: true, description: "One-shot reader for the backup password."},
                {name: "authorizeReplacement", type: "boolean", required: true},
                {name: "quiescent", type: "boolean", description: "Deprecated and ignored. Restore verifies storage readiness itself."},
                {name: "onReport", type: "function", required: true, description: "Receives the report even if Task cancellation rejects getResult()."},
                {name: "mappings", type: "object", description: "Explicit source resource IDs to proposed destination IDs."},
                {name: "safetyBackup", type: "any", description: "Optional {takePassword, save} callbacks, or false to decline."}
            ],
            returns: {type: "object", description: "Per-resource restore and recovery outcomes, warnings and reload requirement."}
        }
    },

    controller({task, backup}) {
        return {
            async execute(file, resources, takePassword, authorizeReplacement, _quiescent, onReport, mappings, safetyBackup) {
                try {
                    // Deliver the final report independently of the Task's terminal status.
                    const report = await backup.restore(file, {resources, password: readPassword(takePassword), authorizeReplacement, mappings, safetyBackup,
                        signal: task.signal, onProgress: taskProgress(task)});
                    observe(onReport, structuredClone(report));
                    if (report.reloadRequired) task.warn("Reload the application to refresh views using restored storage.");
                    if (!report.canceled) {
                        const completed = report.resources.filter(item => item.status === "completed").length;
                        task.info(completed + " of " + report.resources.length + " selected resources restored.");
                    }
                    return report;
                } catch (error) { commandFailure(error, task.signal); }
            }
        };
    }
};
