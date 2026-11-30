// page
export default {
    contract: {
        description: "Explorer page",
        events: {},
        properties: {
            src: {type: "string", default:null, state:true, query:true, description: "Filesystem reference, such as 'named:documents' or 'mem:'"},
            path: {type: "string", default:null, state:true, query:true, description: "Path within the filesystem"}
        },
        methods: {}
    },
    meta: {
        title: "Explorer Page",
        description: "Page for exploring the filesystem",
        classes: ["_main-size-full", "no-padding"]
    },
    style: `

    `,
    template: `
        <x-filesystem root x-prop:src="state.src" x-prop:path="state.path"></x-filesystem>       
    `,    
    state: {
        src: null,
        path: null
    },
    controller({events, state, page}) {
        return {
            load() {
                // load
            }
        }
    }

}
