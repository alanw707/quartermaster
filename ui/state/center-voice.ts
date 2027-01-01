import { useEffect, useRef, useState } from "preact/hooks";
import type { JobState } from "./command-center.ts";

const key = "qm.center.voice";
const phrases = {
  waiting: "A job needs your answer.",
  stuck: "A job failed. Check the details.",
  stopped: "A job stopped.",
  done: "A job finished.",
};

// Never pass user, model, file or tool text to a speech engine.
export function useCenterVoice(jobs: { entry: { id: string }; state: JobState }[], ready: boolean) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(key) === "1");
  const [voice, setVoice] = useState<SpeechSynthesisVoice>();
  const [speech, setSpeech] = useState("");
  const current = useRef<SpeechSynthesisUtterance | undefined>(undefined);
  const previous = useRef<Map<string, JobState> | undefined>(undefined);
  const synth = window.speechSynthesis;
  function stop() {
    if (!current.current) return;
    current.current = undefined;
    setSpeech("");
    synth.cancel();
  }
  useEffect(() => {
    if (!synth || !window.SpeechSynthesisUtterance) return;
    const refresh = () => setVoice(synth.getVoices().find(v => v.localService && /^en(-|$)/i.test(v.lang)));
    refresh();
    synth.addEventListener("voiceschanged", refresh);
    return () => synth.removeEventListener("voiceschanged", refresh);
  }, [synth]);
  useEffect(() => {
    if (!enabled || !voice || !ready) return;
    const keydown = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key.length === 1) stop(); };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("input", stop, true);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("input", stop, true);
      stop();
    };
  }, [enabled, voice, ready]);
  useEffect(() => {
    const last = previous.current;
    previous.current = ready ? new Map(jobs.map(j => [j.entry.id, j.state])) : undefined;
    if (!enabled || !voice || !ready || !last || document.hidden) return;
    const changed = jobs.filter(j => last.get(j.entry.id) !== j.state && (last.has(j.entry.id) || j.state === "waiting"));
    const words = (Object.keys(phrases) as (keyof typeof phrases)[]).filter(state => changed.some(j => j.state === state)).map(state => phrases[state]).join(" ");
    if (!words) return;
    stop();
    const message = new SpeechSynthesisUtterance(words);
    message.voice = voice;
    message.lang = voice.lang;
    message.onend = message.onerror = () => {
      if (current.current === message) { current.current = undefined; setSpeech(""); }
    };
    current.current = message;
    setSpeech(words);
    synth.speak(message);
  }, [jobs, ready, voice, enabled]);
  return { enabled, available: !!voice, speech, toggle() {
    stop();
    localStorage.setItem(key, enabled ? "0" : "1");
    setEnabled(!enabled);
  } };
}
