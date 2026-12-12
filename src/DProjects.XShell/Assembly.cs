using DProjects.Factories;

namespace DProjects.XShell {

    // Exposes the XShell assembly for command and factory discovery.
    public class Assembly : IAssembly {

        // fields
        public static System.Reflection.Assembly Instance = typeof(Assembly).Assembly;
    }

}
