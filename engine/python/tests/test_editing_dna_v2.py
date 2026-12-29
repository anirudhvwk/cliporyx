from osc_engine.editing_dna import load_editing_dna_policy

def test_v2_opt_in(monkeypatch):
    monkeypatch.delenv("OSC_EDITING_DNA_PATH", raising=False)
    load_editing_dna_policy.cache_clear()
    try:
        monkeypatch.setenv("OSC_EDITING_DNA_V2", "1")
        policy = load_editing_dna_policy()
        assert policy.version == "2.0.0"
        assert "not proof" in policy.policy_rules["attribution"]
        assert "square" in policy.layout_recipes
        load_editing_dna_policy.cache_clear()
        monkeypatch.delenv("OSC_EDITING_DNA_V2")
        assert load_editing_dna_policy().version == "1.0.0"
    finally:
        load_editing_dna_policy.cache_clear()
