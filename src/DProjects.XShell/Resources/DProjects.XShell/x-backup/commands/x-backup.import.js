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
                {name: "quiescent", type: "boolean", description: "Confirms storage consumers have stopped; required for existing storage."},
                {name: "onReport", type: "function", required: true, description: "Receives the report even if Task cancellation rejects getResult()."}
            ],
            returns: {type: "object", description: "Per-resource restore and recovery outcomes, warnings and reload requirement."}
        }
    },

    controller({task, backup}) {
        return {
            async execute(file, resources, takePassword, authorizeReplacement, quiescent, onReport) {
                try {
                    // Deliver the final report independently of the Task's terminal status.
                    const report = await backup.restore(file, {resources, password: readPassword(takePassword), authorizeReplacement, quiescent,
                        signal: task.signal, onProgress: taskProgress(task)});
                    observe(onReport, structuredClone(report));
                    if (!report.canceled) {
                        const completed = report.resources.filter(item => item.status === "completed").length;
                        task.info(completed + " of " + report.resources.length + " selected resources restored.");
                        if (report.reloadRequired) task.warn("Reload the application before using restored storage.");
                    }
                    return report;
                } catch (error) { commandFailure(error, task.signal); }
            }
        };
    }
};
