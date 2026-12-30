import { useState, type FormEvent } from "react";
import { Send } from "lucide-react";
import { useSessionStore } from "../../state/sessionStore";

export function TextFallbackBar() {
  const [inputText, setInputText] = useState("");
  const wsConnected = useSessionStore((s) => s.wsConnected);
  const quizSubmitting = useSessionStore((s) => Boolean(s.quiz?.submitting));
  const interruptAndSendText = useSessionStore((s) => s.interruptAndSendText);

  const inputDisabled = !wsConnected || quizSubmitting;
  const canSend = !inputDisabled && Boolean(inputText.trim());

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || inputDisabled) {
      return;
    }
    interruptAndSendText(trimmed);
    setInputText("");
  };

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        padding: "10px 12px",
        borderTop: "1px solid var(--border-subtle)",
        display: "flex",
        gap: "6px",
        alignItems: "center",
      }}
    >
      <input
        type="text"
        aria-label="Ask the tutor"
        placeholder='Ask a question or say "I get it"...'
        value={inputText}
        onChange={(e) => setInputText(e.target.value)}
        disabled={inputDisabled}
        style={{
          flex: 1,
          minWidth: 0,
          height: "32px",
          padding: "0 10px",
          borderRadius: "6px",
          border: "1px solid var(--border-subtle)",
          backgroundColor: "var(--bg-app)",
          color: "var(--text-primary)",
          fontSize: "12.5px",
        }}
      />
      <button
        type="submit"
        disabled={!canSend}
        aria-label="Send message"
        style={{
          height: "32px",
          padding: "0 10px",
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          borderRadius: "6px",
          border: "none",
          backgroundColor: canSend ? "var(--accent-main)" : "var(--bg-elevated)",
          color: canSend ? "#FFFFFF" : "var(--text-secondary)",
          fontSize: "12px",
          fontWeight: 600,
          cursor: canSend ? "pointer" : "not-allowed",
        }}
      >
        <Send size={13} />
        Send
      </button>
    </form>
  );
}
