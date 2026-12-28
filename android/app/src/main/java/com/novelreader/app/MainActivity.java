package com.novelreader.app;

import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setSystemBarDarkIcons(true);
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new ThemeBridge(), "AndroidTheme");
        }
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
}
