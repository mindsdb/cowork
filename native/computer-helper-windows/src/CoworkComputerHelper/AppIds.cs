using System.Runtime.InteropServices;

namespace CoworkComputerHelper;

/// <summary>
/// A window's AppUserModelID (PKEY_AppUserModel_ID through
/// SHGetPropertyStoreForWindow): what the Start menu launches it by. Set by
/// packaged apps (on their ApplicationFrameWindow) and by many desktop apps.
/// Null when the window carries none or it can't be read.
/// </summary>
static class AppIds
{
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
        [PreserveSig] int Commit();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey { public Guid Fmtid; public uint Pid; }

    // PROPVARIANT: the type, three reserved words, then the value (24 bytes on 64-bit Windows).
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant
    {
        [FieldOffset(0)] public ushort Vt;
        [FieldOffset(8)] public IntPtr Pointer;
    }

    const ushort VT_LPWSTR = 31;

    [DllImport("shell32.dll")]
    static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);

    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVariant value);

    static PropertyKey AppUserModelId = new() { Fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Pid = 5 };

    public static string? Of(IntPtr hwnd)
    {
        IPropertyStore? store = null;
        try
        {
            var iid = typeof(IPropertyStore).GUID;
            if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) != 0 || store is null) return null;
            var key = AppUserModelId;
            if (store.GetValue(ref key, out var value) != 0) return null;
            try { return value.Vt == VT_LPWSTR && value.Pointer != IntPtr.Zero ? Marshal.PtrToStringUni(value.Pointer) : null; }
            finally { PropVariantClear(ref value); }
        }
        catch (Exception) { return null; }
        finally { if (store is not null) Marshal.ReleaseComObject(store); }
    }
}
