import { useState, useEffect, useRef, useCallback } from "react";

const PHASES = {
  IDLE: "idle",
  BREATHING: "breathing",
  HOLD_EXHALE: "hold_exhale",
  HOLD_INHALE: "hold_inhale",
  COMPLETE: "complete",
};

const BREATH_COUNT = 30;
const INHALE_HOLD = 15;
const COUNTDOWN_AT = 10; // beeps start this many seconds before hold ends

// ─── Audio Engine ────────────────────────────────────────────────────────────
function createAudioEngine() {
  let ctx = null;

  function getCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  // Synthesized Tibetan singing bowl using FM synthesis + resonant partials
  function bowl(freq, duration, volume) {
    const ac = getCtx();
    const now = ac.currentTime;

    // Carrier (fundamental tone)
    const carrier = ac.createOscillator();
    carrier.type = "sine";
    carrier.frequency.setValueAtTime(freq, now);
    carrier.frequency.setTargetAtTime(freq * 1.0015, now + 0.05, 0.6); // tiny shimmer

    // FM modulator for warmth / "metallic" character
    const mod = ac.createOscillator();
    mod.type = "sine";
    mod.frequency.setValueAtTime(freq * 2.756, now); // inharmonic ratio → bowl character
    const modGain = ac.createGain();
    modGain.gain.setValueAtTime(freq * 0.07, now);
    modGain.gain.exponentialRampToValueAtTime(0.001, now + duration * 0.5);
    mod.connect(modGain);
    modGain.connect(carrier.frequency);

    // First overtone shimmer (~2.76x)
    const ot1 = ac.createOscillator();
    ot1.type = "sine";
    ot1.frequency.setValueAtTime(freq * 2.756, now);
    const ot1g = ac.createGain();
    ot1g.gain.setValueAtTime(volume * 0.09, now);
    ot1g.gain.exponentialRampToValueAtTime(0.001, now + duration * 0.45);
    ot1.connect(ot1g);

    // Second overtone (~5.4x — bright ring)
    const ot2 = ac.createOscillator();
    ot2.type = "sine";
    ot2.frequency.setValueAtTime(freq * 5.4, now);
    const ot2g = ac.createGain();
    ot2g.gain.setValueAtTime(volume * 0.04, now);
    ot2g.gain.exponentialRampToValueAtTime(0.001, now + duration * 0.2);
    ot2.connect(ot2g);

    // Amplitude envelope: sharp strike → long decay
    const amp = ac.createGain();
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(volume, now + 0.012);
    amp.gain.exponentialRampToValueAtTime(volume * 0.4, now + 0.35);
    amp.gain.exponentialRampToValueAtTime(0.001, now + duration);

    // Simple echo/body via short delay feedback
    const delay = ac.createDelay(0.1);
    delay.delayTime.setValueAtTime(0.075, now);
    const fb = ac.createGain();
    fb.gain.setValueAtTime(0.22, now);

    carrier.connect(amp);
    ot1g.connect(amp);
    ot2g.connect(amp);
    amp.connect(delay);
    delay.connect(fb);
    fb.connect(delay);
    amp.connect(ac.destination);
    delay.connect(ac.destination);

    [carrier, mod, ot1, ot2].forEach(o => o.start(now));
    [carrier, mod, ot1, ot2].forEach(o => o.stop(now + duration + 0.1));
  }

  // Tiny high tick for countdown beeps
  function tick(volume = 0.25) {
    const ac = getCtx();
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(900, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.09);
    const g = ac.createGain();
    g.gain.setValueAtTime(volume, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g);
    g.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  return {
    inhale()  { bowl(174, 2.0, 0.42); },             // low warm bowl → breathe in
    exhale()  { bowl(246, 1.4, 0.28); },             // higher, shorter → breathe out
    holdIn()  { bowl(196, 5.5, 0.60); },             // medium gong → hold full
    holdOut() { bowl(110, 6.0, 0.68); },             // deep gong → hold empty
    release() { bowl(174, 4.5, 0.55); },             // warm bowl → release / next phase
    complete() {
      bowl(130, 7, 0.70);
      setTimeout(() => bowl(174, 6, 0.50), 600);
      setTimeout(() => bowl(220, 5, 0.35), 1200);
    },
    tick,
  };
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function WimHofTimer() {
  const [phase, setPhase]           = useState(PHASES.IDLE);
  const [round, setRound]           = useState(1);
  const [totalRounds, setTotalRounds] = useState(3);
  const [breathCount, setBreathCount] = useState(0);
  const [breathDir, setBreathDir]   = useState("in");
  const [holdTimer, setHoldTimer]   = useState(0);
  const [holdTarget, setHoldTarget] = useState(0);

  const intervalRef      = useRef(null);
  const breathIntervalRef = useRef(null);
  const audioRef         = useRef(null);
  const advanceRoundRef  = useRef(null);

  function getAudio() {
    if (!audioRef.current) audioRef.current = createAudioEngine();
    return audioRef.current;
  }

  const getExhaleHoldDuration = (r) => 90 + (r - 1) * 15;

  const clearAll = () => {
    clearInterval(intervalRef.current);
    clearInterval(breathIntervalRef.current);
  };

  const startInhaleHold = useCallback((currentRound, nextRoundFn) => {
    const audio = getAudio();
    audio.holdIn(); // medium gong cue: "breathe in deep and hold"

    setPhase(PHASES.HOLD_INHALE);
    setHoldTimer(INHALE_HOLD);
    setHoldTarget(INHALE_HOLD);
    let t = INHALE_HOLD;

    intervalRef.current = setInterval(() => {
      t--;
      setHoldTimer(t);
      if (t <= 5 && t > 0) audio.tick(0.22);
      if (t <= 0) {
        clearInterval(intervalRef.current);
        audio.release(); // warm bowl: "you're done, next round"
        nextRoundFn(currentRound + 1);
      }
    }, 1000);
  }, []);

  const startExhaleHold = useCallback((currentRound, nextRoundFn) => {
    const audio = getAudio();
    const dur = getExhaleHoldDuration(currentRound);
    audio.holdOut(); // deep gong cue: "exhale everything and hold"

    setPhase(PHASES.HOLD_EXHALE);
    setHoldTimer(dur);
    setHoldTarget(dur);
    let t = dur;

    intervalRef.current = setInterval(() => {
      t--;
      setHoldTimer(t);
      if (t <= COUNTDOWN_AT && t > 0) {
        audio.tick(t <= 5 ? 0.45 : 0.25); // louder in final 5s
      }
      if (t <= 0) {
        clearInterval(intervalRef.current);
        startInhaleHold(currentRound, nextRoundFn);
      }
    }, 1000);
  }, [startInhaleHold]);

  const startBreathing = useCallback((currentRound, nextRoundFn) => {
    const audio = getAudio();
    setPhase(PHASES.BREATHING);
    setBreathCount(0);
    setBreathDir("in");

    let count = 0;
    let dir = "in";
    audio.inhale(); // first cue immediately

    breathIntervalRef.current = setInterval(() => {
      if (dir === "in") {
        dir = "out";
        setBreathDir("out");
        audio.exhale();
      } else {
        dir = "in";
        count++;
        setBreathCount(count);
        setBreathDir("in");
        if (count >= BREATH_COUNT) {
          clearInterval(breathIntervalRef.current);
          startExhaleHold(currentRound, nextRoundFn);
        } else {
          audio.inhale();
        }
      }
    }, 1500);
  }, [startExhaleHold]);

  const advanceRound = useCallback((nextRound) => {
    if (nextRound > totalRounds) {
      setPhase(PHASES.COMPLETE);
      getAudio().complete();
      return;
    }
    setRound(nextRound);
    startBreathing(nextRound, (n) => advanceRoundRef.current(n));
  }, [totalRounds, startBreathing]);

  useEffect(() => { advanceRoundRef.current = advanceRound; }, [advanceRound]);

  const start = () => {
    clearAll();
    setRound(1);
    setBreathCount(0);
    setBreathDir("in");
    setHoldTimer(0);
    startBreathing(1, (n) => advanceRoundRef.current(n));
  };

  const reset = () => {
    clearAll();
    setPhase(PHASES.IDLE);
    setRound(1);
    setBreathCount(0);
  };

  useEffect(() => () => clearAll(), []);

  // Visual state
  const progress = holdTarget > 0 ? holdTimer / holdTarget : 0;
  const circumference = 2 * Math.PI * 110;

  const breathScale =
    phase === PHASES.BREATHING ? (breathDir === "in" ? 1.18 : 0.85)
    : phase === PHASES.HOLD_EXHALE ? 0.82
    : phase === PHASES.HOLD_INHALE ? 1.18
    : 1;

  const phaseLabel = {
    [PHASES.IDLE]:       "Ready to Begin",
    [PHASES.BREATHING]:  breathDir === "in" ? "Inhale" : "Exhale",
    [PHASES.HOLD_EXHALE]: "Hold — Lungs Empty",
    [PHASES.HOLD_INHALE]: "Hold — Lungs Full",
    [PHASES.COMPLETE]:   "Session Complete",
  }[phase];

  const phaseColor = {
    [PHASES.IDLE]:       "#64b5f6",
    [PHASES.BREATHING]:  breathDir === "in" ? "#80deea" : "#4dd0e1",
    [PHASES.HOLD_EXHALE]: "#ef9a9a",
    [PHASES.HOLD_INHALE]: "#a5d6a7",
    [PHASES.COMPLETE]:   "#ce93d8",
  }[phase];

  const isCountingDown =
    (phase === PHASES.HOLD_EXHALE || phase === PHASES.HOLD_INHALE) &&
    holdTimer <= COUNTDOWN_AT && holdTimer > 0;

  return (
    <div style={{
      minHeight: "100vh",
      background: "radial-gradient(ellipse at 30% 20%, #0d1f3c 0%, #050d1a 60%, #020810 100%)",
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      fontFamily: "'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, serif",
      color: "#e0f4ff", padding: "2rem", position: "relative", overflow: "hidden",
    }}>

      {/* Stars */}
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
        {Array.from({ length: 60 }).map((_, i) => (
          <div key={i} style={{
            position: "absolute",
            width: (Math.random() * 2 + 1) + "px", height: (Math.random() * 2 + 1) + "px",
            borderRadius: "50%", background: "white",
            opacity: Math.random() * 0.6 + 0.1,
            left: Math.random() * 100 + "%", top: Math.random() * 100 + "%",
            animation: `twinkle ${2 + Math.random() * 3}s ease-in-out infinite alternate`,
            animationDelay: Math.random() * 3 + "s",
          }} />
        ))}
      </div>

      <style>{`
        @keyframes twinkle    { from { opacity:0.1; } to { opacity:0.7; } }
        @keyframes pulse-ring { 0%,100%{opacity:0.15;transform:scale(1);} 50%{opacity:0.4;transform:scale(1.05);} }
        @keyframes float      { 0%,100%{transform:translateY(0);} 50%{transform:translateY(-8px);} }
        @keyframes fadeIn     { from{opacity:0;transform:translateY(10px);} to{opacity:1;transform:translateY(0);} }
        @keyframes beep-flash { 0%,100%{opacity:1;} 50%{opacity:0.35;} }
      `}</style>

      {/* Title */}
      <div style={{ textAlign: "center", marginBottom: "2.5rem", animation: "fadeIn 1s ease" }}>
        <h1 style={{ fontSize: "clamp(1.8rem,4vw,2.8rem)", fontWeight: 400, letterSpacing: "0.15em", color: "#b3e5fc", margin: 0 }}>
          WIM HOF
        </h1>
        <p style={{ fontSize: "0.85rem", letterSpacing: "0.35em", color: "#4dd0e1", margin: "0.3rem 0 0", textTransform: "uppercase" }}>
          Breathing Method
        </p>
      </div>

      {/* Round dots */}
      {phase !== PHASES.IDLE && phase !== PHASES.COMPLETE && (
        <div style={{ display: "flex", gap: "0.6rem", marginBottom: "2rem" }}>
          {Array.from({ length: totalRounds }).map((_, i) => (
            <div key={i} style={{
              width: "10px", height: "10px", borderRadius: "50%",
              background: i < round - 1 ? "#4dd0e1" : i === round - 1 ? phaseColor : "rgba(255,255,255,0.15)",
              transition: "all 0.5s ease",
              boxShadow: i === round - 1 ? `0 0 8px ${phaseColor}` : "none",
            }} />
          ))}
        </div>
      )}

      {/* Orb */}
      <div style={{ position: "relative", width: "280px", height: "280px", marginBottom: "2rem" }}>
        {(phase === PHASES.HOLD_EXHALE || phase === PHASES.HOLD_INHALE) && (
          <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", transform: "rotate(-90deg)" }} viewBox="0 0 260 260">
            <circle cx="130" cy="130" r="110" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="4" />
            <circle cx="130" cy="130" r="110" fill="none"
              stroke={phaseColor} strokeWidth="4" strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * progress}
              style={{
                transition: "stroke-dashoffset 1s linear",
                filter: `drop-shadow(0 0 ${isCountingDown ? "12px" : "6px"} ${phaseColor})`,
                animation: isCountingDown ? "beep-flash 1s ease-in-out infinite" : "none",
              }}
            />
          </svg>
        )}

        {phase === PHASES.BREATHING && [1, 2].map(i => (
          <div key={i} style={{
            position: "absolute", inset: `${i * -20}px`, borderRadius: "50%",
            border: `1px solid ${phaseColor}33`,
            animation: `pulse-ring ${2 + i * 0.5}s ease-in-out infinite`,
            animationDelay: i * 0.4 + "s",
          }} />
        ))}

        <div style={{
          position: "absolute", inset: "30px", borderRadius: "50%",
          background: `radial-gradient(circle at 35% 35%, ${phaseColor}55, ${phaseColor}11 70%)`,
          border: `1px solid ${phaseColor}44`,
          transform: `scale(${breathScale})`,
          transition: phase === PHASES.BREATHING ? "transform 1.5s cubic-bezier(0.4,0,0.2,1)" : "transform 0.8s ease",
          boxShadow: `0 0 40px ${phaseColor}33, 0 0 80px ${phaseColor}15, inset 0 0 30px ${phaseColor}22`,
          display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column",
          animation: phase === PHASES.IDLE ? "float 3s ease-in-out infinite" : "none",
        }}>
          {(phase === PHASES.HOLD_EXHALE || phase === PHASES.HOLD_INHALE) && (
            <div style={{ textAlign: "center" }}>
              <div style={{
                fontSize: "3rem", fontWeight: 300, lineHeight: 1, color: phaseColor,
                textShadow: `0 0 20px ${phaseColor}`,
                animation: isCountingDown ? "beep-flash 1s ease-in-out infinite" : "none",
              }}>
                {holdTimer}
              </div>
              <div style={{ fontSize: "0.65rem", letterSpacing: "0.2em", color: `${phaseColor}aa`, marginTop: "0.3rem" }}>SECONDS</div>
            </div>
          )}
          {phase === PHASES.BREATHING && (
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: "2.2rem", fontWeight: 300, color: phaseColor, textShadow: `0 0 15px ${phaseColor}` }}>
                {breathCount}/{BREATH_COUNT}
              </div>
              <div style={{ fontSize: "0.6rem", letterSpacing: "0.2em", color: `${phaseColor}88`, marginTop: "0.2rem" }}>BREATHS</div>
            </div>
          )}
          {(phase === PHASES.IDLE || phase === PHASES.COMPLETE) && (
            <div style={{ fontSize: "2rem", opacity: 0.6 }}>◇</div>
          )}
        </div>
      </div>

      {/* Phase label */}
      <div style={{
        fontSize: "clamp(1rem,2.5vw,1.3rem)", letterSpacing: "0.12em",
        color: phaseColor, textShadow: `0 0 20px ${phaseColor}88`,
        marginBottom: "0.5rem", textAlign: "center", minHeight: "2rem",
        transition: "color 0.5s ease",
      }}>
        {phaseLabel}
      </div>

      {/* Round / target label */}
      {phase !== PHASES.IDLE && phase !== PHASES.COMPLETE && (
        <div style={{ fontSize: "0.75rem", letterSpacing: "0.25em", color: "rgba(255,255,255,0.3)", marginBottom: "1.2rem" }}>
          ROUND {round} OF {totalRounds}
          {phase === PHASES.HOLD_EXHALE && ` · TARGET ${getExhaleHoldDuration(round)}s`}
        </div>
      )}

      {/* Sound key — shown during session so user can learn cues before closing eyes */}
      {phase !== PHASES.IDLE && phase !== PHASES.COMPLETE && (
        <div style={{
          fontSize: "0.6rem", letterSpacing: "0.1em", color: "rgba(255,255,255,0.16)",
          textAlign: "center", lineHeight: 2.2, marginBottom: "0.5rem",
        }}>
          🎵 LOW BOWL = INHALE &nbsp;·&nbsp; HIGH BOWL = EXHALE<br />
          DEEP GONG = HOLD EMPTY &nbsp;·&nbsp; MID GONG = HOLD FULL<br />
          BEEPS = ALMOST DONE &nbsp;·&nbsp; WARM BOWL = NEXT ROUND
        </div>
      )}

      {/* Idle setup */}
      {phase === PHASES.IDLE && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "1.5rem", animation: "fadeIn 0.8s ease" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
            <span style={{ fontSize: "0.8rem", letterSpacing: "0.15em", color: "rgba(255,255,255,0.4)" }}>ROUNDS</span>
            {[1, 2, 3, 4, 5].map(n => (
              <button key={n} onClick={() => setTotalRounds(n)} style={{
                width: "36px", height: "36px", borderRadius: "50%",
                background: totalRounds === n ? "#4dd0e1" : "transparent",
                border: `1px solid ${totalRounds === n ? "#4dd0e1" : "rgba(255,255,255,0.2)"}`,
                color: totalRounds === n ? "#050d1a" : "rgba(255,255,255,0.5)",
                cursor: "pointer", fontSize: "0.85rem", fontFamily: "inherit",
                transition: "all 0.2s ease",
                boxShadow: totalRounds === n ? "0 0 12px #4dd0e1aa" : "none",
              }}>
                {n}
              </button>
            ))}
          </div>

          <div style={{ fontSize: "0.7rem", color: "rgba(255,255,255,0.25)", letterSpacing: "0.1em", textAlign: "center", lineHeight: 1.8 }}>
            30 power breaths · exhale hold {Array.from({ length: totalRounds }).map((_, i) => `${getExhaleHoldDuration(i + 1)}s`).join(' · ')} · 15s inhale hold
          </div>

          <button onClick={start} style={{
            padding: "0.9rem 3rem", background: "transparent",
            border: "1px solid #4dd0e1", borderRadius: "2px",
            color: "#4dd0e1", fontSize: "0.85rem", letterSpacing: "0.3em",
            cursor: "pointer", fontFamily: "inherit", textTransform: "uppercase",
            transition: "all 0.3s ease", boxShadow: "0 0 20px #4dd0e133",
          }}
          onMouseEnter={e => { e.target.style.background="#4dd0e1"; e.target.style.color="#050d1a"; e.target.style.boxShadow="0 0 30px #4dd0e166"; }}
          onMouseLeave={e => { e.target.style.background="transparent"; e.target.style.color="#4dd0e1"; e.target.style.boxShadow="0 0 20px #4dd0e133"; }}>
            Begin
          </button>
        </div>
      )}

      {/* Complete */}
      {phase === PHASES.COMPLETE && (
        <div style={{ textAlign: "center", animation: "fadeIn 1s ease" }}>
          <div style={{ fontSize: "0.85rem", letterSpacing: "0.2em", color: "#ce93d8", marginBottom: "1.5rem", textShadow: "0 0 20px #ce93d888" }}>
            {totalRounds} ROUND{totalRounds > 1 ? "S" : ""} COMPLETE
          </div>
          <button onClick={reset} style={{
            padding: "0.8rem 2.5rem", background: "transparent",
            border: "1px solid rgba(255,255,255,0.25)", borderRadius: "2px",
            color: "rgba(255,255,255,0.5)", fontSize: "0.75rem", letterSpacing: "0.3em",
            cursor: "pointer", fontFamily: "inherit", textTransform: "uppercase",
          }}>
            Again
          </button>
        </div>
      )}

      {/* Stop */}
      {phase !== PHASES.IDLE && phase !== PHASES.COMPLETE && (
        <button onClick={reset} style={{
          marginTop: "1.5rem", background: "none", border: "none",
          color: "rgba(255,255,255,0.2)", fontSize: "0.7rem", letterSpacing: "0.25em",
          cursor: "pointer", fontFamily: "inherit", textTransform: "uppercase",
        }}>
          stop
        </button>
      )}
    </div>
  );
}