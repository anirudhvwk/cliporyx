"""Bounded local ASR gap recovery; never generate words without timestamps."""
from __future__ import annotations

def uncovered_windows(cues, duration: float, min_gap: float=1.1, max_windows: int=3):
    """Prioritize opening gaps, then longest gaps. Do not replace existing cues."""
    cursor=0.0
    gaps=[]
    for cue in sorted(cues,key=lambda c:c.start_seconds):
        start=max(0.0,min(duration,cue.start_seconds))
        if start-cursor>=min_gap: gaps.append((cursor,start))
        cursor=max(cursor,min(duration,cue.end_seconds))
    if duration-cursor>=min_gap: gaps.append((cursor,duration))
    # Limit work and long silent sections; no more than 3 x 12 seconds.
    gaps=sorted(gaps,key=lambda g:(g[0]>0.01,-(g[1]-g[0]),g[0]))
    return [(s,min(e,s+12.0)) for s,e in gaps[:max_windows]]

def append_recovered(result,retry,start:float,end:float):
    """Only accept locally timestamped, trusted cues wholly inside an uncovered gap."""
    accepted=[]
    for c in retry.cues:
        if c.needs_review or (c.confidence or 0)<.72 or not c.words: continue
        s,e=c.start_seconds+start,c.end_seconds+start
        if s<start-1e-5 or e>end+.001 or e<=s: continue
        if any(min(e,x.end_seconds)>max(s,x.start_seconds)+.001 for x in result.cues+accepted): continue
        words=[w.model_copy(update={"start_seconds":round(w.start_seconds+start,3),"end_seconds":round(w.end_seconds+start,3)}) for w in c.words]
        if any(w.start_seconds<s-.001 or w.end_seconds>e+.001 or w.end_seconds<=w.start_seconds for w in words): continue
        accepted.append(c.model_copy(update={"start_seconds":round(s,3),"end_seconds":round(e,3),"words":words}))
    if not accepted: return 0
    result.cues=sorted(result.cues+accepted,key=lambda c:c.start_seconds)
    for w in retry.words:
        s,e=w.start_seconds+start,w.end_seconds+start
        if any(s>=c.start_seconds-.001 and e<=c.end_seconds+.001 for c in accepted):
            result.words.append(w.model_copy(update={"start_seconds":round(s,3),"end_seconds":round(e,3)}))
    result.words.sort(key=lambda w:w.start_seconds)
    if result.display_language=="none":
        result.display_language=retry.display_language
        result.language=retry.language
        result.language_probability=retry.language_probability
        result.hinglish_applied=retry.hinglish_applied
    elif result.display_language!=retry.display_language:
        result.diagnostics.append("NEEDS_REVIEW: mixed recognized languages across windows; verify script and text.")
    result.no_speech_reason=None
    return len(accepted)
