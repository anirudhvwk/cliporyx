from types import SimpleNamespace as S
from osc_contracts import CaptionCue, CaptionWord, TranscriptResult, TranscriptWord
from osc_engine.caption_recovery import uncovered_windows, append_recovered

def test_opening_gap_priority_and_bounded_retry():
    assert uncovered_windows([S(start_seconds=8,end_seconds=10)],25)==[(0.0,8),(10,22)]

def test_trusted_local_words_rebased():
    c=CaptionCue(start_seconds=1,end_seconds=2,text="hello",confidence=.9,words=[CaptionWord(start_seconds=1,end_seconds=2,word="hello")])
    r=TranscriptResult()
    retry=TranscriptResult(language="en",display_language="English",cues=[c],words=[TranscriptWord(start_seconds=1,end_seconds=2,word="hello",probability=.9)])
    assert append_recovered(r,retry,3,6)==1
    assert r.cues[0].words[0].start_seconds==4
    assert r.display_language=="English"
    assert append_recovered(r,retry,3,6)==0
    c.needs_review=True
    assert append_recovered(r,retry,7,10)==0
