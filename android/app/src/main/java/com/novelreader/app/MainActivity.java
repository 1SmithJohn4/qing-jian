package com.novelreader.app;

import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private OnBackPressedCallback backCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setSystemBarDarkIcons(true);
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new ThemeBridge(), "AndroidTheme");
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
