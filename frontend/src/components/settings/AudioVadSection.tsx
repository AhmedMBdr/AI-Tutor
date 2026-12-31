import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { RefreshCw } from "lucide-react";
import {
  loadAudioSettings, saveAudioSettings, subscribeAudioSettings, type AudioVadSettings,
} from "../../audio/audioSettings";
import {
  actionBtnStyle, badgeStyle, fieldStyle, hintTextStyle, inputStyle, sectionCardStyle, sectionHeaderStyle,
} from "./settingsStyles";

interface MicOption {
  deviceId: string;
  label: string;
}

const KBD_STYLE = {
  fontFamily: "var(--font-mono)", fontSize: "11px", padding: "2px 8px", borderRadius: "4px",
  backgroundColor: "var(--bg-elevated)", border: "1px solid var(--border-subtle)", color: "var(--text-primary)",
} as const;

export function AudioVadSection(): JSX.Element {
  const [audio, setAudio] = useState<AudioVadSettings>(() => loadAudioSettings());
  const [mics, setMics] = useState<MicOption[]>([]);
  const [deviceNote, setDeviceNote] = useState("");
  const mountedRef = useRef(true);
  const enumSeqRef = useRef(0);

  useEffect(() => subscribeAudioSettings(setAudio), []);

  const refreshDevices = useCallback(() => {
    const enumerate = navigator.mediaDevices?.enumerateDevices;
    if (typeof enumerate !== "function") {
      setDeviceNote("Microphone enumeration unavailable — using system default.");
      return;
    }
    const seq = ++enumSeqRef.current;
    Promise.resolve()
      .then(() => navigator.mediaDevices.enumerateDevices())
      .then((devices) => {
        if (!mountedRef.current || seq !== enumSeqRef.current) return;
        const inputs = devices
          .filter((d) => d.kind === "audioinput" && d.deviceId)
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label.trim() || `Microphone ${idx + 1}`,
          }));
        setMics(inputs);
        setDeviceNote(inputs.length === 0 ? "No extra microphones detected — using system default." : "");
      })
      .catch(() => {
        if (!mountedRef.current || seq !== enumSeqRef.current) return;
        setMics([]);
        setDeviceNote("Microphone permission denied or unavailable — using system default.");
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    refreshDevices();
    return () => { mountedRef.current = false; };
  }, [refreshDevices]);

  const hasSelectedMic = !audio.micDeviceId || mics.some((m) => m.deviceId === audio.micDeviceId);

  return (
    <section style={sectionCardStyle} aria-label="Audio and VAD">
      <div style={sectionHeaderStyle}>
        <span>4. Audio &amp; VAD</span>
        <span style={badgeStyle("neutral")}>Browser Local</span>
      </div>

      <div style={fieldStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <label htmlFor="settings-mic-select">Microphone</label>
          <button
            type="button"
            onClick={refreshDevices}
            style={{ ...actionBtnStyle, height: "22px", padding: "0 7px", fontSize: "11px" }}
          >
            <RefreshCw size={11} />
            Refresh Devices
          </button>
        </div>
        <select
          id="settings-mic-select"
          aria-label="Microphone"
          style={inputStyle}
          value={audio.micDeviceId}
          onChange={(e) => setAudio(saveAudioSettings({ micDeviceId: e.target.value }))}
        >
          <option value="">System Default</option>
          {!hasSelectedMic && (
            <option value={audio.micDeviceId}>Saved Microphone ({audio.micDeviceId.slice(0, 8)})</option>
          )}
          {mics.map((mic) => (
            <option key={mic.deviceId} value={mic.deviceId}>{mic.label}</option>
          ))}
        </select>
      </div>
      {deviceNote && <span style={hintTextStyle}>{deviceNote}</span>}

      <label style={fieldStyle}>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <span>VAD Sensitivity</span>
          <span style={hintTextStyle}>{audio.positiveSpeechThreshold.toFixed(2)}</span>
        </div>
        <input
          type="range"
          aria-label="VAD Sensitivity"
          min={0.5}
          max={0.9}
          step={0.05}
          value={audio.positiveSpeechThreshold}
          onChange={(e) => setAudio(saveAudioSettings({ positiveSpeechThreshold: Number(e.target.value) }))}
        />
        <span style={hintTextStyle}>0.50 sensitive · 0.90 strict (higher ignores background noise)</span>
      </label>

      <label style={fieldStyle}>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <span>Min Speech Duration</span>
          <span style={hintTextStyle}>{audio.minSpeechMs} ms</span>
        </div>
        <input
          type="range"
          aria-label="Min Speech Duration"
          min={250}
          max={600}
          step={10}
          value={audio.minSpeechMs}
          onChange={(e) => setAudio(saveAudioSettings({ minSpeechMs: Number(e.target.value) }))}
        />
      </label>

      <div
        style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          fontSize: "12px", color: "var(--text-secondary)", paddingTop: "4px",
          borderTop: "1px solid var(--border-subtle)",
        }}
      >
        <span>Push-to-Talk Key</span>
        <kbd style={KBD_STYLE}>Space</kbd>
      </div>
    </section>
  );
}
