import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Captions, ChevronLeft, ChevronRight, ListOrdered, Lock, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import { buildScenes } from '../../lib/workflow/slides.js'
import WorkflowDiagram from './WorkflowDiagram.jsx'
import { WorkflowDialog } from './parts.jsx'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const TICK_MS = 100

// Only voices that run on this device: the caption text never leaves the browser. Remote/cloud voices are never used.
function useLocalVoice() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [voice, setVoice] = useState(null)
  useEffect(() => {
    if (!supported) return undefined
    const pick = () => {
      const local = window.speechSynthesis.getVoices().filter((entry) => entry.localService)
      setVoice(local.find((entry) => /^en(-|_)?US/i.test(entry.lang)) || local.find((entry) => /^en/i.test(entry.lang)) || local[0] || null)
    }
    pick()
    window.speechSynthesis.addEventListener('voiceschanged', pick)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', pick)
  }, [supported])
  return { supported, voice }
}

function SceneVisual({ scene }) {
  const code = scene.response && scene.kind === 'prepare' ? scene.response : scene.code
  if (!code) return null
  const lines = code.text.split('\n')
  return (
    <div className="wf-enter relative overflow-hidden rounded-lg bg-graphite p-3 text-xs text-slate-100 ring-2 ring-sky-400/60">
      <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-sky-300">{code.label}</p>
      <pre className="whitespace-pre-wrap break-words">{lines.slice(0, 14).join('\n')}{lines.length > 14 ? '\n…' : ''}</pre>
    </div>
  )
}

/** Animated, captioned tutorial generated from the workflow definition. Not a video file; nothing is executed. */
export default function TutorialPlayer({ open, onOpenChange, definition }) {
  const scenes = useMemo(() => (definition ? buildScenes(definition) : []), [definition])
  const [index, setIndex] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [finished, setFinished] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [captions, setCaptions] = useState(true)
  const [transcript, setTranscript] = useState(false)
  const [narration, setNarration] = useState(false)
  const [spoken, setSpoken] = useState(true)
  const { supported, voice } = useLocalVoice()
  const canNarrate = supported && Boolean(voice)
  const scene = scenes[Math.min(index, scenes.length - 1)]
  const utterance = useRef(null)

  const stopSpeech = useCallback(() => {
    if (supported) window.speechSynthesis.cancel()
    utterance.current = null
  }, [supported])

  useEffect(() => {
    if (open) { setIndex(0); setElapsed(0); setFinished(false); setPlaying(true) }
    else { setPlaying(false); stopSpeech() }
  }, [open, definition?.id, stopSpeech])
  useEffect(() => () => stopSpeech(), [stopSpeech])

  // Narration: one utterance per scene, restarted on scene change, speed change or resume.
  useEffect(() => {
    stopSpeech()
    if (!open || !playing || !narration || !canNarrate || !scene) { setSpoken(true); return }
    const line = new SpeechSynthesisUtterance(scene.caption)
    line.voice = voice
    line.rate = speed
    line.onend = () => setSpoken(true)
    line.onerror = () => setSpoken(true)
    utterance.current = line
    setSpoken(false)
    window.speechSynthesis.speak(line)
    return undefined
  }, [open, playing, narration, canNarrate, voice, scene, speed, stopSpeech])

  // Timeline: advance after the scene's reading time (and after narration finishes, when it's on).
  useEffect(() => {
    if (!open || !playing || !scene) return undefined
    const timer = setInterval(() => setElapsed((value) => value + TICK_MS * speed), TICK_MS)
    return () => clearInterval(timer)
  }, [open, playing, scene, speed])
  useEffect(() => {
    if (!playing || !scene || elapsed < scene.durationMs || !spoken) return
    if (index >= scenes.length - 1) { setPlaying(false); setFinished(true); return }
    setIndex((value) => value + 1)
    setElapsed(0)
  }, [elapsed, playing, scene, spoken, index, scenes.length])

  if (!definition || !scene) return null
  const jump = (next) => { setIndex(Math.max(0, Math.min(scenes.length - 1, next))); setElapsed(0); setFinished(false) }
  const togglePlay = () => {
    if (finished) { jump(0); setPlaying(true); return }
    setPlaying((value) => !value)
  }
  const progress = Math.min(1, elapsed / scene.durationMs)

  return (
    <WorkflowDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Animated tutorial · ${definition.apiName}`}
      description="Generated from the latest workflow information. Learning only: nothing is sent to any API."
      footer={(
        <div className="flex w-full flex-wrap items-center gap-2">
          <button type="button" onClick={() => jump(index - 1)} disabled={index === 0} aria-label="Previous scene" className="rounded-md border border-line p-1.5 disabled:opacity-50"><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
          <button type="button" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} className="inline-flex items-center gap-1 rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white">{playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}{playing ? 'Pause' : finished ? 'Play again' : 'Play'}</button>
          <button type="button" onClick={() => jump(index + 1)} disabled={index === scenes.length - 1} aria-label="Next scene" className="rounded-md border border-line p-1.5 disabled:opacity-50"><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          <button type="button" onClick={() => { jump(0); setPlaying(true) }} aria-label="Replay from the start" className="rounded-md border border-line p-1.5"><RotateCcw className="h-4 w-4" aria-hidden="true" /></button>
          <label className="ml-auto flex items-center gap-1 text-xs text-ink-muted">Speed
            <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} className="h-8 rounded-md border border-line bg-surface px-1.5 text-xs text-ink">
              {SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
            </select>
          </label>
          <button type="button" aria-pressed={captions} onClick={() => setCaptions((value) => !value)} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-semibold ${captions ? 'border-navy bg-navy text-white' : 'border-line'}`}><Captions className="h-4 w-4" aria-hidden="true" />Captions</button>
          <button type="button" aria-pressed={transcript} onClick={() => setTranscript((value) => !value)} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-semibold ${transcript ? 'border-navy bg-navy text-white' : 'border-line'}`}><ListOrdered className="h-4 w-4" aria-hidden="true" />Transcript</button>
          <button type="button" aria-pressed={narration} disabled={!canNarrate} title={canNarrate ? 'Narration uses an on-device voice; the text never leaves this browser.' : 'No on-device voice is available in this browser, so narration is off. Captions show everything.'} onClick={() => setNarration((value) => !value)} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-semibold disabled:opacity-50 ${narration ? 'border-navy bg-navy text-white' : 'border-line'}`}>{narration ? <Volume2 className="h-4 w-4" aria-hidden="true" /> : <VolumeX className="h-4 w-4" aria-hidden="true" />}Narration</button>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="flex gap-1" aria-hidden="true">
          {scenes.map((entry, position) => (
            <button key={entry.id} type="button" tabIndex={-1} onClick={() => jump(position)} className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted ring-1 ring-line">
              <span className="block h-full bg-navy dark:bg-sky-400" style={{ width: `${position < index ? 100 : position === index ? progress * 100 : 0}%` }} />
            </button>
          ))}
        </div>
        <p className="sr-only" aria-live="polite">Scene {index + 1} of {scenes.length}: {scene.title}</p>
        <div className="rounded-lg border border-line bg-surface-muted/40 p-4">
          <WorkflowDiagram definition={definition} focus={scene.focus} edge={scene.edge || null} animate={playing && Boolean(scene.edge)} showRelated={scene.kind === 'related' || scene.kind === 'intro'} />
          <div key={scene.id} className="wf-enter mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">Scene {index + 1} of {scenes.length}</p>
              <h3 className="text-xl font-black text-ink">{scene.title}</h3>
              {scene.inputs?.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                  {scene.inputs.slice(0, 8).map((input) => <li key={input.key} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] ring-1 ring-inset ${input.required ? 'bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-100' : 'bg-surface text-ink-muted ring-line'}`}>{input.name}{input.secret && <Lock className="h-3 w-3" aria-label="secret" />}</li>)}
                </ul>
              )}
              {scene.warning && <p className="text-xs text-amber-800 dark:text-amber-200">{scene.warning}</p>}
            </div>
            <SceneVisual scene={scene} />
          </div>
        </div>
        {captions && <p className="rounded-md bg-graphite px-4 py-2 text-center text-sm text-white">{scene.caption}</p>}
        {transcript && (
          <ol className="space-y-1 text-xs">
            {scenes.map((entry, position) => (
              <li key={entry.id}>
                <button type="button" onClick={() => jump(position)} className={`w-full rounded px-2 py-1 text-left ${position === index ? 'bg-sky-50 font-semibold text-ink dark:bg-sky-500/10' : 'text-ink-muted hover:bg-surface-muted'}`}>{position + 1}. {entry.caption}</button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </WorkflowDialog>
  )
}
