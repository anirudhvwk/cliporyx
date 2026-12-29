"""Local review-oriented speech recovery. No provider calls or invented timestamps."""
from __future__ import annotations
import re
from typing import Iterable
# Exact lexical forms only; do not change words or numbers based on context.
COMMON_HINDI = {"भाई":"bhai","नहीं":"nahi","हाँ":"haan","हां":"haan","क्या":"kya","कैसे":"kaise","क्यों":"kyun","अच्छा":"achha","देखो":"dekho","यार":"yaar","मुझे":"mujhe","तुम":"tum","मैं":"main","ये":"ye","वो":"woh","है":"hai","हैं":"hain","बहुत":"bahut","चलो":"chalo","रुको":"ruko","मत":"mat","कर":"kar","करो":"karo","सब":"sab","एक":"ek","दो":"do","और":"aur","हो":"ho","था":"tha","थी":"thi","गया":"gaya","गई":"gayi","बस":"bas","मार":"maar","वाला":"wala","वाली":"wali"}
def romanize_token(text, fallback):
    return re.sub(r"[\u0900-\u097f]+",lambda m:COMMON_HINDI.get(m.group(),fallback(m.group())),text)
def review_gaps(cues:Iterable,duration:float,limit:int=4):
    trusted=sorted((c for c in cues if not getattr(c,"needs_review",False) and (getattr(c,"confidence",0) or 0)>=.72),key=lambda c:c.start_seconds)
    gaps=[]; cursor=0.
    for cue in trusted:
        if cue.start_seconds-cursor>=1.1:gaps.append((cursor,min(duration,cue.start_seconds)))
        cursor=max(cursor,min(duration,cue.end_seconds))
    if duration-cursor>=1.1:gaps.append((cursor,duration))
    windows=[]
    for start,end in gaps:
        while end-start>=1.1:
            stop=min(start+10,end);windows.append((start,stop));start=stop
    return windows[:limit]

def speech_focus(pcm):
    """Bounded local band-limited alternative; preserves duration and timing. Not source separation."""
    import numpy as np
    if len(pcm)<1600:return pcm
    spec=np.fft.rfft(pcm)
    freq=np.fft.rfftfreq(len(pcm),1/16000)
    gain=np.minimum(1.,freq/180.)*np.minimum(1.,3800/np.maximum(1,freq))
    out=np.fft.irfft(spec*gain,n=len(pcm)).astype(np.float32)
    peak=float(np.max(np.abs(out)))
    return out*(min(2.,.85/peak) if peak>1e-6 else 1.)

def merge_review_recovery(result,retry,start,end):
    """Try each trusted cue transactionally; preserve review cues if merge fails."""
    from .caption_recovery import append_recovered
    count=0
    for t in retry.cues:
        if t.needs_review or (t.confidence or 0)<.72 or not t.words:continue
        replaced=[c for c in result.cues if c.needs_review and
                   t.start_seconds+start<=c.start_seconds+.05 and t.end_seconds+start>=c.end_seconds-.05]
        saved_cues=list(result.cues);saved_words=list(result.words)
        result.cues=[c for c in result.cues if c not in replaced]
        result.words=[w for w in result.words if not any(w.start_seconds>=c.start_seconds-.01 and w.end_seconds<=c.end_seconds+.01 for c in replaced)]
        n=append_recovered(result,retry.model_copy(update={"cues":[t]}),start,end)
        if not n:
            result.cues=saved_cues;result.words=saved_words
        count+=n
    return count
