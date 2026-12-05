import {commandFailure, readPassword, taskProgress} from "../utils/command-task.js";

export default {
    contract: {
        label: "Create configuration backup",
        description: "Exports the selected Preferences or Vault databases to an encrypted .xbackup file.",
        execute: {
            parameters: [
                {name: "resources", type: "array", required: true},
                {name: "takePassword", type: "function", required: true, description: "One-shot reader for the backup password."}
            ],
            returns: {type: "string", format: "blob-url", description: "Encrypted backup URL. Revoke when done; expires after five minutes."}
        }
    },

    controller({task, backup}) {
        return {
            async execute(resources, takePassword) {
                try {
                    // Transfer no plaintext data to the Task or to its diagnostic output.
                    const {file} = await backup.export({resources, password: readPassword(takePassword),
                        signal: task.signal, onProgress: taskProgress(task)});
                    task.signal.throwIfAborted();
                    const url = URL.createObjectURL(file);
                    const revoke = () => {
                        URL.revokeObjectURL(url);
                        clearTimeout(expire);
                        task.signal.removeEventListener("abort", revoke);
                    };
                    const expire = setTimeout(revoke, 300_000);
                    expire?.unref?.();
                    task.signal.addEventListener("abort", revoke, {once: true});
                    task.info("Encrypted .xbackup file created. Download it within five minutes.");
                    return url;
                } catch (error) { commandFailure(error, task.signal); }
            }
        };
    }
};
