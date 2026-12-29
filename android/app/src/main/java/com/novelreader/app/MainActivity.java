package com.novelreader.app;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.UUID;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private OnBackPressedCallback backCallback;
    private volatile boolean volumeTurnEnabled = true;
    private volatile boolean readerActive = false;
    private volatile String pendingImportJson = null;
    private volatile String lastIntentUri = "";
    private volatile long lastIntentAtMs = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setSystemBarDarkIcons(true);
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new ThemeBridge(), "AndroidTheme");
            webView.addJavascriptInterface(new NativeBridge(), "AndroidNative");
        }
        backCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv == null) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                    return;
                }
                wv.evaluateJavascript("Boolean(window.handleAppBack && window.handleAppBack())", value -> {
                    if ("true".equals(value)) {
                        return;
                    }
                    runOnUiThread(() -> {
                        setEnabled(false);
                        getOnBackPressedDispatcher().onBackPressed();
                        setEnabled(true);
                    });
                });
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backCallback);
        if (savedInstanceState == null) {
            handleIncomingIntent(getIntent());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (volumeTurnEnabled && readerActive) {
            int keyCode = event.getKeyCode();
            if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    final int dir = keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ? 1 : -1;
                    WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                    if (wv != null) {
                        wv.evaluateJavascript(
                            "Boolean(window.handleVolumeKey && window.handleVolumeKey(" + dir + "))",
                            null
                        );
                    }
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        final Uri uri = intent.getData();
        if (uri == null) {
            return;
        }
        final String uriStr = uri.toString();
        final long now = System.currentTimeMillis();
        synchronized (this) {
            if (uriStr.equals(lastIntentUri) && (now - lastIntentAtMs) < 2500L) {
                return;
            }
            lastIntentUri = uriStr;
            lastIntentAtMs = now;
        }
        // 消费掉 action，避免后续状态恢复重复触发
        intent.setAction(null);
        final String fallbackMime = intent.getType() != null ? intent.getType() : "";
        new Thread(() -> {
            try {
                String name = resolveDisplayName(uri);
                String mime = getContentResolver().getType(uri);
                if (mime == null || mime.isEmpty()) mime = fallbackMime;
                String safeName = sanitizeFileName(name);
                File incomingDir = new File(getCacheDir(), "incoming");
                if (!incomingDir.exists() && !incomingDir.mkdirs()) {
                    return;
                }
                String token = UUID.randomUUID().toString();
                File dest = new File(incomingDir, token + "_" + safeName);
                try (InputStream in = getContentResolver().openInputStream(uri);
                     FileOutputStream out = new FileOutputStream(dest)) {
                    if (in == null) return;
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                    }
                }
                JSONObject json = new JSONObject();
                json.put("token", token);
                json.put("name", name);
                json.put("mime", mime);
                json.put("url", "/_capacitor_file_" + dest.getAbsolutePath());
                final String payload = json.toString();
                pendingImportJson = payload;
                runOnUiThread(() -> {
                    WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                    if (wv != null) {
                        wv.evaluateJavascript(
                            "window.handleNativeOpenFile && window.handleNativeOpenFile(" + payload + ")",
                            null
                        );
                    }
                });
            } catch (Exception ignored) {
                // 无法读取外部 URI 时静默忽略，避免崩溃
            }
        }).start();
    }

    private String resolveDisplayName(Uri uri) {
        if ("content".equals(uri.getScheme())) {
            try (Cursor cursor = getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null
            )) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) {
                        String val = cursor.getString(idx);
                        if (val != null && !val.trim().isEmpty()) return val.trim();
                    }
                }
            } catch (Exception ignored) {
            }
        }
        String last = uri.getLastPathSegment();
        if (last != null && !last.trim().isEmpty()) return last.trim();
        return "book";
    }

    private String sanitizeFileName(String name) {
        String cleaned = name.replaceAll("[^a-zA-Z0-9._-]", "_");
        return cleaned.isEmpty() ? "book" : cleaned;
    }

    private void setSystemBarDarkIcons(boolean lightBars) {
        runOnUiThread(() -> {
            Window window = getWindow();
            View decor = window.getDecorView();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(lightBars);
                controller.setAppearanceLightNavigationBars(lightBars);
            }
        });
    }

    private final class ThemeBridge {
        @JavascriptInterface
        public void setDark(boolean isDark) {
            setSystemBarDarkIcons(!isDark);
        }
    }

    private final class NativeBridge {
        @JavascriptInterface
        public void setKeepScreenOn(boolean keepOn) {
            runOnUiThread(() -> {
                if (keepOn) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void setVolumeTurnEnabled(boolean enabled) {
            volumeTurnEnabled = enabled;
        }

        @JavascriptInterface
        public void setReaderActive(boolean active) {
            readerActive = active;
        }

        @JavascriptInterface
        public String takePendingImport() {
            String val = pendingImportJson;
            pendingImportJson = null;
            return val != null ? val : "";
        }

        @JavascriptInterface
        public void cleanupImportFile(String token) {
            if (token == null || !token.matches("[a-fA-F0-9-]+")) return;
            File incomingDir = new File(getCacheDir(), "incoming");
            File[] files = incomingDir.listFiles();
            if (files == null) return;
            String prefix = token + "_";
            for (File f : files) {
                if (f.getName().startsWith(prefix)) {
                    f.delete();
                }
            }
        }
    }
}
