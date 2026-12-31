using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

[assembly: AssemblyTitle("LumenDiff")]
[assembly: AssemblyDescription("LumenDiff 图像比对桌面应用")]
[assembly: AssemblyProduct("LumenDiff")]
[assembly: AssemblyCompany("LumenDiff")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

namespace LumenDiffLauncher
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string targetExe = Path.Combine(baseDir, "release", "win-unpacked", "LumenDiff.exe");
                if (!File.Exists(targetExe))
                {
                    return 1;
                }

                var psi = new ProcessStartInfo
                {
                    FileName = targetExe,
                    WorkingDirectory = Path.GetDirectoryName(targetExe),
                    UseShellExecute = false,
                    Arguments = BuildArguments(args),
                };

                Process.Start(psi);
                return 0;
            }
            catch
            {
                return 1;
            }
        }

        private static string BuildArguments(string[] args)
        {
            if (args == null || args.Length == 0) return string.Empty;
            var sb = new StringBuilder();
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) sb.Append(' ');
                string a = args[i] ?? string.Empty;
                sb.Append('"').Append(a.Replace("\"", "\\\"")).Append('"');
            }
            return sb.ToString();
        }
    }
}
