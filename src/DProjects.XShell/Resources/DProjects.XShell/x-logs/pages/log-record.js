import {presentLogRecord} from "../utils/record.js";

// page
export default {
    meta: {title: "Log record", description: "Inspect a stored log record and its arguments."},
    contract: {
        properties: {
            id: {type:"integer", default:null, state:true, query:true, description:"Stored log record ID."},
            timestamp: {type:"number", default:null, state:true, query:true, description:"Stored timestamp in epoch milliseconds."}
        }
    },
    style: `
        .level {text-transform:capitalize;}
    `,
    template: `
        <div x-if="state.record">
            <p>
                <time x-attr:datetime="state.record.iso" x-text="state.record.time"></time>
                · <strong class="level" x-text="state.record.level"></strong>
                · <span x-text="state.record.category"></span>
            </p>
            <x-object name="Arguments" expanded x-prop:value="state.record.args"></x-object>
        </div>
        <x-notice x-elseif="state.error" type="error" role="alert" x-prop:message="state.error"></x-notice>
        <x-empty x-else label="Log record unavailable" message="The record may have expired or been removed."></x-empty>
    `,
    state: {record: null, error: ""},
    controller({state, logReader}) {
        let unloaded = false;

        return {
            async load() {
                // Read only the selected timestamp and follow continuations if records share that millisecond.
                const {id, timestamp} = state;
                if (!Number.isSafeInteger(id) || !Number.isFinite(timestamp)) return;
                let cursor;
                try {
                    do {
                        const result = await logReader.query({from: timestamp, to: timestamp, ...(cursor ? {cursor} : {})});
                        if (unloaded) return;
                        const record = result.items.find(item => item.id === id);
                        if (record) {
                            state.record = presentLogRecord(record);
                            return;
                        }
                        cursor = result.nextCursor;
                    } while (cursor);
                } catch (error) {
                    if (!unloaded) state.error = error?.message || String(error);
                }
            },
            unload() {
                // Release pending inspection work when the stack closes.
                unloaded = true;
            }
        };
    }
};
