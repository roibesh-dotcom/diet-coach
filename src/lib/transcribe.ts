/**
 * Voice-note transcription through any OpenAI-compatible /audio/transcriptions endpoint
 * (OpenAI gpt-4o-transcribe, Groq whisper-large-v3, ...). WhatsApp voice notes are audio/ogg (Opus).
 */
export type Transcriber = ((audio: Buffer, mimeType: string, language: "he" | "en") => Promise<string>) | null;

export function makeTranscriber(env: NodeJS.ProcessEnv = process.env): Transcriber {
  const key = env.STT_API_KEY;
  if (!key) return null;
  const base = (env.STT_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = env.STT_MODEL || "gpt-4o-transcribe";
  return async (audio, mimeType, language) => {
    const form = new FormData();
    const type = mimeType.split(";")[0] || "audio/ogg";
    form.append("file", new Blob([new Uint8Array(audio)], { type }), "voice.ogg");
    form.append("model", model);
    form.append("language", language);
    const res = await fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
    });
    if (!res.ok) throw new Error(`transcription ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { text?: string };
    return (json.text ?? "").trim();
  };
}
