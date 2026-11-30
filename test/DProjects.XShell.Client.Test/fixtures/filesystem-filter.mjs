export default class TestFilter {
    #driver;
    #options;
    #committed = 0;

    constructor({filterDriver}, options) {
        this.#driver = filterDriver;
        this.#options = options;
        this.#driver.events.push(["create", options.id]);
    }

    match(context) {
        // Record the representation seen by matching, even when the filter declines it.
        const {id, prefix = ""} = this.#options;
        this.#driver.events.push(["match", id, context]);
        return context.content.startsWith(prefix);
    }

    async load(context) {
        // Strip a synthetic envelope and supply any configured representation metadata.
        const {id, prefix = "", name, extension, contentType} = this.#options;
        this.#driver.events.push(["load", id, context]);
        await this.#driver.load?.(id, context);
        return {content: context.content.slice(prefix.length), name, extension, contentType};
    }

    async save(context) {
        // Stage the next state without committing it during the transformation.
        const {id, prefix = ""} = this.#options;
        this.#driver.events.push(["save", id, context, this.#committed]);
        await this.#driver.save?.(id, context);
        return {content: prefix + context.content, commit: this.#committed + 1};
    }

    async afterSave(commit, entry) {
        // Make the staged state visible to the next save only after a write succeeds.
        this.#driver.events.push(["commit", this.#options.id, commit, entry]);
        await this.#driver.afterSave?.(this.#options.id);
        this.#committed = commit;
    }

    dispose() {
        this.#driver.events.push(["dispose", this.#options.id]);
        return this.#driver.dispose?.(this.#options.id);
    }
}
