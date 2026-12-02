// agyp-ac: the small Win32 helper of agyp. It creates AppContainer profiles, grants a container access to folders and
// starts a program inside a container with the caller's console or pipes as its standard handles.
//
//   agyp-ac sid <container>                           create the container if needed, print its SID
//   agyp-ac delete <container>                        delete the container profile
//   agyp-ac find <container>                          print the SID of an existing container, exit 1 if there is none
//   agyp-ac grant <container> <mode>=<path> ...       mode rx | m | f; prints "granted" or "present" per path
//   agyp-ac check <container> <mode>=<path> ...       like grant, but changes nothing: "present" or "missing" per path
//   agyp-ac winsta <container> [check|revoke]         let the container create desktops on this window station (agy's command tool needs it)
//   agyp-ac revoke <container> <path> ...             remove every ACE of the container from the paths
//   agyp-ac run <container> <cwd> <command line>      run inside the container, exit with its exit code
//
// run maps <cwd> to a free drive letter for the length of the run (like subst) and starts the program there. A
// container cannot read the root of C: or D:, and PowerShell, which agy runs every command through, cannot start a
// program from a folder whose drive it cannot read; the root of a mapped drive is the folder itself, which it can.
//
// The child gets this process's environment block and standard handles. Compiled by scripts/build-native.mjs with the
// csc.exe that ships with Windows (.NET Framework 4); no SDK is needed.
using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

public static class AgypAc
{
    // internetClient, internetClientServer, privateNetworkClientServer
    static readonly string[] Capabilities = { "S-1-15-3-1", "S-1-15-3-2", "S-1-15-3-3" };

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeleteAppContainerProfile(string name);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int GetAppContainerFolderPath(string sid, out IntPtr path);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out string s);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSidToSid(string s, out IntPtr sid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool GetUserObjectSecurity(IntPtr h, ref uint info, byte[] sd, uint len, out uint needed);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool SetUserObjectSecurity(IntPtr h, ref uint info, byte[] sd);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool DefineDosDevice(uint flags, string device, string target);
    [DllImport("kernel32.dll")] static extern uint GetLogicalDrives();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);

    static int Main(string[] args)
    {
        try
        {
            if (args.Length < 2) return Usage();
            switch (args[0])
            {
                case "sid": Console.WriteLine(ContainerSid(args[1], true)); return 0;
                case "delete":
                    Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(args[1]));
                    return 0;
                case "find":
                    {
                        // Deriving a SID works for any name; the folder path only exists for a created profile.
                        string found = ContainerSid(args[1], false);
                        IntPtr folder;
                        if (GetAppContainerFolderPath(found, out folder) != 0) return 1;
                        Marshal.FreeCoTaskMem(folder);
                        Console.WriteLine(found);
                        return 0;
                    }
                case "grant":
                    for (int i = 2; i < args.Length; i++) Console.WriteLine(Grant(args[1], args[i], false));
                    return 0;
                case "check":
                    for (int i = 2; i < args.Length; i++) Console.WriteLine(Grant(args[1], args[i], true));
                    return 0;
                case "winsta":
                    Console.WriteLine(WindowStation(args[1], args.Length > 2 ? args[2] : ""));
                    return 0;
                case "revoke":
                    for (int i = 2; i < args.Length; i++) Console.WriteLine(Revoke(args[1], args[i]));
                    return 0;
                case "run":
                    if (args.Length != 4) return Usage();
                    return Run(args[1], args[2], args[3]);
                default: return Usage();
            }
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("agyp-ac: " + e.Message);
            return 125;
        }
    }

    static int Usage()
    {
        Console.Error.WriteLine("usage: agyp-ac sid|delete|find <container> | grant|check <container> <rx|m|f>=<path>... | revoke <container> <path>... | run <container> <cwd> <command line>");
        return 2;
    }

    // The SID of the container, creating its profile when it does not exist yet (0x800700B7 = already exists).
    static string ContainerSid(string name, bool create)
    {
        IntPtr sid = IntPtr.Zero;
        int hr = create ? CreateAppContainerProfile(name, name, "agyp profile " + name, IntPtr.Zero, 0, out sid) : 1;
        if (hr != 0) Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(name, out sid));
        string s;
        ConvertSidToStringSid(sid, out s);
        return s;
    }

    static string Grant(string container, string spec, bool checkOnly)
    {
        int eq = spec.IndexOf('=');
        if (eq < 1) throw new ArgumentException("grant needs <mode>=<path>: " + spec);
        string mode = spec.Substring(0, eq).ToLowerInvariant();
        string path = spec.Substring(eq + 1);
        FileSystemRights rights;
        switch (mode)
        {
            case "rx": rights = FileSystemRights.ReadAndExecute; break;
            case "m": rights = FileSystemRights.Modify | FileSystemRights.Synchronize; break;
            case "f": rights = FileSystemRights.FullControl; break;
            default: throw new ArgumentException("mode must be rx, m or f: " + spec);
        }
        SecurityIdentifier sid = new SecurityIdentifier(ContainerSid(container, !checkOnly));
        DirectoryInfo dir = new DirectoryInfo(path);
        DirectorySecurity sec = dir.GetAccessControl(AccessControlSections.Access);
        foreach (FileSystemAccessRule r in sec.GetAccessRules(true, false, typeof(SecurityIdentifier)))
        {
            if (r.IdentityReference.Equals(sid) && r.AccessControlType == AccessControlType.Allow
                && (r.FileSystemRights & rights) == rights
                && r.InheritanceFlags == (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)
                && r.PropagationFlags == PropagationFlags.None)
                return "present " + path;
        }
        if (checkOnly) return "missing " + path;
        sec.AddAccessRule(new FileSystemAccessRule(sid, rights,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        dir.SetAccessControl(sec);
        return "granted " + path;
    }

    // WINSTA_ENUMDESKTOPS | WINSTA_READATTRIBUTES | WINSTA_CREATEDESKTOP | WINSTA_ENUMERATE | READ_CONTROL
    const int DesktopMask = 0x10000000; // GENERIC_ALL
    const int WinStaMask = 0x0001 | 0x0002 | 0x0008 | 0x0100 | 0x00020000;

    // agy runs every command it is asked to on a desktop of its own; a container may not create one on the window
    // station unless the station's ACL says so.
    static string WindowStation(string container, string action)
    {
        SecurityIdentifier sid = new SecurityIdentifier(ContainerSid(container, action == ""));
        IntPtr station = GetProcessWindowStation();
        uint info = 4; // DACL_SECURITY_INFORMATION
        uint needed;
        GetUserObjectSecurity(station, ref info, null, 0, out needed);
        byte[] bytes = new byte[needed];
        if (!GetUserObjectSecurity(station, ref info, bytes, needed, out needed)) throw new Win32Exception();
        RawSecurityDescriptor sd = new RawSecurityDescriptor(bytes, 0);
        if (action == "revoke")
        {
            for (int i = sd.DiscretionaryAcl.Count - 1; i >= 0; i--)
            {
                CommonAce ce = sd.DiscretionaryAcl[i] as CommonAce;
                if (ce != null && ce.SecurityIdentifier.Equals(sid)) sd.DiscretionaryAcl.RemoveAce(i);
            }
            byte[] revoked = new byte[sd.BinaryLength];
            sd.GetBinaryForm(revoked, 0);
            if (!SetUserObjectSecurity(station, ref info, revoked)) throw new Win32Exception();
            return "revoked window station";
        }
        // Two ACEs: access to the station itself, and an inherit-only one that every desktop created on it carries
        // (a desktop takes its ACL from its window station; without it a process on agy's new desktop cannot start).
        bool onStation = false, onDesktops = false;
        foreach (GenericAce a in sd.DiscretionaryAcl)
        {
            CommonAce ca = a as CommonAce;
            if (ca == null || !ca.SecurityIdentifier.Equals(sid) || ca.AceQualifier != AceQualifier.AccessAllowed) continue;
            if ((ca.AceFlags & AceFlags.InheritOnly) != 0) onDesktops |= (ca.AccessMask & DesktopMask) == DesktopMask;
            else onStation |= (ca.AccessMask & WinStaMask) == WinStaMask;
        }
        if (onStation && onDesktops) return "present window station";
        if (action == "check") return "missing window station";
        if (!onStation)
            sd.DiscretionaryAcl.InsertAce(0, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, WinStaMask, sid, false, null));
        if (!onDesktops)
            sd.DiscretionaryAcl.InsertAce(0, new CommonAce(AceFlags.ObjectInherit | AceFlags.ContainerInherit | AceFlags.InheritOnly,
                AceQualifier.AccessAllowed, DesktopMask, sid, false, null));
        byte[] outBytes = new byte[sd.BinaryLength];
        sd.GetBinaryForm(outBytes, 0);
        if (!SetUserObjectSecurity(station, ref info, outBytes)) throw new Win32Exception();
        return "granted window station";
    }

    static string Revoke(string container, string path)
    {
        SecurityIdentifier sid = new SecurityIdentifier(ContainerSid(container, false));
        DirectoryInfo dir = new DirectoryInfo(path);
        if (!dir.Exists) return "missing " + path;
        DirectorySecurity sec = dir.GetAccessControl(AccessControlSections.Access);
        sec.PurgeAccessRules(sid);
        dir.SetAccessControl(sec);
        return "revoked " + path;
    }

    // Map the folder to the highest free drive letter; returns "X:" or null when there is none (the run then uses the folder itself).
    static string MapDrive(string folder)
    {
        if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return null;
        using (Mutex m = new Mutex(false, "agyp-drive-letters"))
        {
            m.WaitOne();
            try
            {
                uint used = GetLogicalDrives();
                for (int i = 25; i >= 5; i--) // Z down to F
                {
                    if ((used & (1u << i)) != 0) continue;
                    string drive = ((char)('A' + i)).ToString() + ":";
                    if (DefineDosDevice(0, drive, Path.GetFullPath(folder))) return drive;
                }
            }
            finally { m.ReleaseMutex(); }
        }
        return null;
    }

    static int Run(string container, string cwd, string commandLine)
    {
        string drive = MapDrive(cwd);
        try { return RunIn(container, drive != null ? drive + "\\" : cwd, commandLine); }
        finally { if (drive != null) DefineDosDevice(2 | 4, drive, Path.GetFullPath(cwd)); } // DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE
    }

    static int RunIn(string container, string cwd, string commandLine)
    {
        IntPtr containerSid;
        Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(container, out containerSid));

        int sz = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
        IntPtr capsPtr = Marshal.AllocHGlobal(sz * Capabilities.Length);
        for (int i = 0; i < Capabilities.Length; i++)
        {
            IntPtr c;
            if (!ConvertStringSidToSid(Capabilities[i], out c)) throw new Win32Exception();
            Marshal.StructureToPtr(new SID_AND_ATTRIBUTES { Sid = c, Attributes = 4 }, capsPtr + i * sz, false); // SE_GROUP_ENABLED
        }
        SECURITY_CAPABILITIES sc = new SECURITY_CAPABILITIES { AppContainerSid = containerSid, Capabilities = capsPtr, CapabilityCount = (uint)Capabilities.Length };
        IntPtr scPtr = Marshal.AllocHGlobal(Marshal.SizeOf(sc));
        Marshal.StructureToPtr(sc, scPtr, false);

        // Standard handles: inherited by the child, and only these.
        IntPtr hin = GetStdHandle(-10), hout = GetStdHandle(-11), herr = GetStdHandle(-12);
        List<IntPtr> handles = new List<IntPtr>();
        foreach (IntPtr h in new IntPtr[] { hin, hout, herr })
        {
            if (h == IntPtr.Zero || h == new IntPtr(-1) || handles.Contains(h)) continue;
            SetHandleInformation(h, 1, 1); // HANDLE_FLAG_INHERIT
            handles.Add(h);
        }
        IntPtr handleList = Marshal.AllocHGlobal(IntPtr.Size * Math.Max(1, handles.Count));
        for (int i = 0; i < handles.Count; i++) Marshal.WriteIntPtr(handleList, i * IntPtr.Size, handles[i]);
        bool anyConsole = false;
        foreach (IntPtr h in handles) { uint mode; if (GetConsoleMode(h, out mode)) anyConsole = true; }

        int attrCount = handles.Count > 0 ? 2 : 1;
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, attrCount, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(list, attrCount, 0, ref size)) throw new Win32Exception();
        if (!UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020009, scPtr, (IntPtr)Marshal.SizeOf(sc), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(); // SECURITY_CAPABILITIES
        if (handles.Count > 0 && !UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020002, handleList, (IntPtr)(IntPtr.Size * handles.Count), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(); // HANDLE_LIST

        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(si);
        si.lpAttributeList = list;
        if (handles.Count > 0)
        {
            si.StartupInfo.dwFlags = 0x100; // STARTF_USESTDHANDLES
            si.StartupInfo.hStdInput = hin; si.StartupInfo.hStdOutput = hout; si.StartupInfo.hStdError = herr;
        }
        // EXTENDED_STARTUPINFO_PRESENT, plus CREATE_NO_WINDOW when there is no console to share (all pipes).
        uint flags = 0x00080000 | (anyConsole ? 0u : 0x08000000u);
        PROCESS_INFORMATION pi;
        Console.CancelKeyPress += (s, e) => e.Cancel = true; // Ctrl+C belongs to the child
        if (!CreateProcess(null, commandLine, IntPtr.Zero, IntPtr.Zero, handles.Count > 0, flags, IntPtr.Zero,
                string.IsNullOrEmpty(cwd) ? null : cwd, ref si, out pi))
            throw new Win32Exception();
        CloseHandle(pi.hThread);
        WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(pi.hProcess, out code);
        CloseHandle(pi.hProcess);
        return unchecked((int)code);
    }
}
