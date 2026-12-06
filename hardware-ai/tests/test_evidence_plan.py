from unittest.mock import Mock

from hardware_ai.assistant import Generation, Selection, answer, evidence_context
from hardware_ai.document_search import DocumentQuery, Evidence
from hardware_ai.evidence_plan import retrieve_for_answer


def passage(identifier, text, heading="Processor", version="1"):
    return Evidence(id=identifier, source_key="manufacturer", title="Product data", publisher="Manufacturer",
                    url="https://example.com/spec", version=version, heading=heading, page=None, content=text,
                    related_hardware=[{"id": 7, "name": "Board-7"}], score=0.8)


def test_facet_retrieval_is_bounded_and_preserves_identity_and_metadata_filters():
    query = DocumentQuery(question="What RAM and NVMe capacity does this board support?",
                          hardware_id=7, source_key="manufacturer", publisher="Manufacturer", version="2")
    start = passage(1, "Board-7 has four DDR5 memory slots.")
    nvme = passage(2, "Board-7 has two M.2 NVMe slots.", "Storage")
    memory = passage(3, "Board-7 supports 128 GB of RAM.", "Memory")
    retrieve = Mock(side_effect=[[start], [memory], [nvme]])
    assert retrieve_for_answer(query, retrieve) == [start, memory, nvme]
    assert retrieve.call_count == 3
    for (request,), _ in retrieve.call_args_list:
        assert (request.hardware_id, request.source_key, request.publisher, request.version) == (7, "manufacturer", "Manufacturer", "2")


def test_authoritative_compatibility_requires_the_engine():
    provider = Mock()
    result = answer("Can this motherboard support DDR5 RAM and NVMe SSDs?",
                    [passage(1, "This board supports DDR5 RAM.")], provider)
    assert result["reason"] == "compatibility_check_required" and result["status"] == "retrieval_only"
    provider.select.assert_not_called()


def test_unrelated_evidence_and_conflicting_sockets_inhibit_assertions():
    provider = Mock()
    quote = "Board-7 supports DDR5 RAM."
    provider.select.return_value = Generation(Selection(claims=[{"id": 1, "quote": quote}]), "mock", 50, 8)
    result = answer("Which socket does Board-7 use?", [passage(1, quote)], provider)
    assert result["reason"] == "insufficient_claim_coverage"
    result = answer("Which socket does Board-7 use?", [
        passage(2, "Board-7 uses socket AM5."),
        passage(3, "Board-7 uses socket AM4.", version="2"),
    ], provider)
    assert result["reason"] == "conflicting_sources"
    assert result["claims"] == [] and len(result["sources"]) == 2


def test_context_deduplicates_passages_with_the_same_attribution():
    original = passage(1, "Board-7 supports DDR5 RAM.")
    duplicate = passage(2, "Board-7   supports DDR5 RAM.")
    new_version = passage(3, original.content, version="2")
    assert evidence_context([original, duplicate, new_version]) == [original, new_version]
