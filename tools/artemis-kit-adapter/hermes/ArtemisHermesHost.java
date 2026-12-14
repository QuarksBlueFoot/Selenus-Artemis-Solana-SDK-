import com.facebook.soloader.nativeloader.NativeLoader;
import com.facebook.soloader.nativeloader.NativeLoaderDelegate;

/**
 * Starts the Hermes runner inside a Java VM, so the parts of Hermes that call
 * into Android through JNI (Intl) work as they do in an application.
 */
public final class ArtemisHermesHost {
    private static native int run(String[] arguments);

    public static void main(String[] arguments) {
        final String directory = System.getProperty("artemis.dir", "/data/local/tmp/artemis-hermes");
        // Libraries are loaded from the runner's own folder, in dependency order.
        NativeLoader.init(new NativeLoaderDelegate() {
            @Override public boolean loadLibrary(String shortName, int flags) { return true; }
            @Override public String getLibraryPath(String libName) { return directory + "/" + libName; }
            @Override public int getSoSourcesVersion() { return 0; }
        });
        for (String library : new String[] { "libc++_shared.so", "libfbjni.so", "libjsi.so", "libhermesvm.so", "libhermes-host.so" }) {
            System.load(directory + "/" + library);
        }
        int code = run(arguments);
        System.out.flush();
        System.exit(code);
    }
}
