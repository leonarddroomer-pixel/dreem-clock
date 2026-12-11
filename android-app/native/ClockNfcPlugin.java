package com.dreemapps.clock;

import android.app.Activity;
import android.content.Intent;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Bundle;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// dreem Clock card reader. While the app is in front and reading is on, Android hands every NFC card or tag
// to the app (reader mode): no "Empty tag" pop-up, no system sound. Only the tag's serial number is sent to the app.
@CapacitorPlugin(name = "ClockNfc")
public class ClockNfcPlugin extends Plugin implements NfcAdapter.ReaderCallback {
    private boolean on = false;

    @PluginMethod
    public void status(PluginCall call) {
        NfcAdapter a = NfcAdapter.getDefaultAdapter(getContext());
        JSObject r = new JSObject();
        r.put("supported", a != null);
        r.put("enabled", a != null && a.isEnabled());
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) { on = true; enable(); call.resolve(); }

    @PluginMethod
    public void stop(PluginCall call) { on = false; disable(); call.resolve(); }

    @PluginMethod
    public void openSettings(PluginCall call) {
        getActivity().startActivity(new Intent(Settings.ACTION_NFC_SETTINGS));
        call.resolve();
    }

    @Override
    protected void handleOnResume() { if (on) enable(); }

    @Override
    protected void handleOnPause() { disable(); }

    private void enable() {
        final Activity act = getActivity();
        final NfcAdapter a = NfcAdapter.getDefaultAdapter(act);
        if (a == null) return;
        final Bundle o = new Bundle();
        o.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 250);
        final NfcAdapter.ReaderCallback cb = this;
        act.runOnUiThread(() -> a.enableReaderMode(act, cb,
            NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F
            | NfcAdapter.FLAG_READER_NFC_V | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS, o));
    }

    private void disable() {
        final Activity act = getActivity();
        final NfcAdapter a = NfcAdapter.getDefaultAdapter(act);
        if (a == null) return;
        act.runOnUiThread(() -> { try { a.disableReaderMode(act); } catch (Exception e) { } });
    }

    @Override
    public void onTagDiscovered(Tag tag) {
        byte[] id = tag.getId();
        StringBuilder sb = new StringBuilder();
        for (byte b : id) sb.append(String.format("%02x", b));
        JSObject d = new JSObject();
        d.put("id", sb.toString());
        notifyListeners("tag", d);
    }
}
