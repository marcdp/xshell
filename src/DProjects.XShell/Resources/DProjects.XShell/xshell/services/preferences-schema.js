// Owned by Preferences; shared with configuration backup without loading the Service.
export const STORE_NAME = "preferences";
export const NAME_INDEX = "name";
export const preferencesSchema = {
    version: 1,
    stores: [{name: STORE_NAME, keyPath: "id", autoIncrement: false,
        indexes: [{name: NAME_INDEX, keyPath: "name", unique: true, multiEntry: false}]}]
};
