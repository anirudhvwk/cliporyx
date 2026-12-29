from types import SimpleNamespace as S
from osc_contracts import CaptionCue, CaptionWord, TranscriptResult, TranscriptWord
from osc_engine.owner_asr import merge_review_recovery, review_gaps, romanize_token

def test_uncertain_words_do_not_block_retry():
    assert review_gaps([S(start_seconds=2,end_seconds=5,needs_review=True,confidence=.8),S(start_seconds=14,end_seconds=20,needs_review=False,confidence=.9)],21)==[(0.,10.),(10.,14)]
def test_known_hinglish_spellings_keep_english():
    assert romanize_token("भाई clutch देखो!",lambda s:s)=="bhai clutch dekho!"

def test_merge_review_recovery_rolls_back_on_failed_append():
    review_cue = CaptionCue(
        start_seconds=1.0,
        end_seconds=2.5,
        text="uncertain speech",
        confidence=0.45,
        needs_review=True,
        words=[CaptionWord(start_seconds=1.0, end_seconds=1.6, word="uncertain"), CaptionWord(start_seconds=1.6, end_seconds=2.5, word="speech")],
    )
    kept_cue = CaptionCue(
        start_seconds=5.0,
        end_seconds=6.0,
        text="clutch",
        confidence=0.95,
        needs_review=False,
        words=[CaptionWord(start_seconds=5.0, end_seconds=6.0, word="clutch")],
    )
    result = TranscriptResult(
        language="en",
        display_language="English",
        cues=[review_cue, kept_cue],
        words=[
            TranscriptWord(start_seconds=1.0, end_seconds=1.6, word="uncertain", probability=0.45),
            TranscriptWord(start_seconds=1.6, end_seconds=2.5, word="speech", probability=0.45),
            TranscriptWord(start_seconds=5.0, end_seconds=6.0, word="clutch", probability=0.95),
        ],
    )
    # Candidate replacement extends past retry window end (4.0 > 3.0), so append_recovered returns 0.
    bad_retry = TranscriptResult(
        language="en",
        display_language="English",
        cues=[
            CaptionCue(
                start_seconds=0.8,
                end_seconds=4.0,
                text="out of bounds",
                confidence=0.91,
                needs_review=False,
                words=[CaptionWord(start_seconds=0.8, end_seconds=4.0, word="out of bounds")],
            )
        ],
        words=[TranscriptWord(start_seconds=0.8, end_seconds=4.0, word="out of bounds", probability=0.91)],
    )
    assert merge_review_recovery(result, bad_retry, 0.0, 3.0) == 0
    assert [c.text for c in result.cues] == ["uncertain speech", "clutch"]
    assert result.cues[0].needs_review is True
    assert [w.word for w in result.words] == ["uncertain", "speech", "clutch"]
