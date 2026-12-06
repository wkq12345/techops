"""Exercise the native TechOps frontend with synthetic API fixtures.

Install playwright in a local virtual environment and pass a Chromium executable.
No browser API request in this test reaches Laravel or Ollama.
"""

import argparse
from pathlib import Path
from types import SimpleNamespace
import re
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


ORIGIN = "http://localhost:5173"
PERMISSIONS = ["products.view", "products.update", "inventory.view", "sales.create", "repairs.view", "purchases.create"]
CATEGORIES = ["cpu", "motherboard", "ram", "gpu", "storage", "psu", "case"]
NAMES = ["Ryzen 5 9600X", "B650 motherboard", "DDR5 32 GB kit", "Radeon RX 7600", "NVMe 1 TB", "750 W power supply", "ATX mid tower"]
PRODUCTS = [
    {"id": i, "name": name, "sku": f"DEMO-{i}", "selling_price": "300.00", "status": "active",
     "product_type": "physical", "tracking_type": "quantity", "cost_price": "240.00"}
    for i, name in enumerate(NAMES, 1)
]
WAREHOUSES = [{"id": 1, "name": "Main Store", "code": "MAIN", "status": "active"}]
LOCATIONS = [{"id": 7, "warehouse_id": 1, "name": "Rack A", "code": "A", "status": "active", "available_quantity": 12}]
REPAIR = {"id": 2, "number": "REP-DEMO", "status": "diagnosing", "customer_name": "Demo customer"}
FINDING = {"rule": "cpu_bios", "label": "CPU BIOS support", "status": "unknown",
           "message": "Exact BIOS version needs review.", "mandatory": True}
SOURCE = {"id": 1, "title": "AMD processor specifications", "publisher": "AMD", "url": "https://www.amd.com/",
          "version": "Demo", "heading": "Socket", "page": None, "related_hardware": [], "content": "The CPU uses AM5."}


class Fixture:
    def __init__(self):
        self.role = "admin"
        self.permissions = PERMISSIONS
        self.mapped = False
        self.offline = False
        self.sales = []
        self.contexts = []
        self.signed_in = True
        self.chats = {}

    def dispatch(self, route):
        path = urlparse(route.request.url).path
        method = route.request.method
        payload = route.request.post_data_json if method in {"POST", "PUT", "PATCH"} else None

        def deliver(data, **kwargs):
            route.fulfill(json={"data": data}, **kwargs)

        if path == "/api/v1/ai-tools/execute":
            destinations = {
                "search_products": "/api/v1/hardware-search",
                "validate_compatibility": "/api/v1/hardware-compatibility/validate",
                "generate_pc_build": "/api/v1/pc-build-agent/plan",
                "retrieve_knowledge": "/api/v1/technical-assistant",
            }
            outcomes = []
            for call in payload["calls"]:
                tool, arguments = call["tool"], call["arguments"]
                if tool == "compare_products":
                    parts = arguments["parts"]
                    assert [item["catalogue_id"] for item in parts] == [1, 2]
                    outcomes.append({"tool": tool, "status": 200, "executed": True, "duration_ms": 1,
                                     "data": [{"hardware_catalogue_id": i, "name": name, "specifications": {"socket": "AM5"}}
                                              for i, name in [(1, NAMES[0]), (2, "Reference CPU")]]})
                    continue
                if tool == "prepare_sales_draft":
                    assert arguments["confirmed"] and arguments["sale_draft"] == "alternative-1"
                    outcomes.append({"tool": tool, "status": 200, "data": {"sale_draft": arguments["sale_draft"],
                                         "items": [{"product_id": i, "quantity": 1} for i in range(1, 8)]},
                                     "executed": True, "duration_ms": 1})
                    continue

                def respond(*, json, status=200):
                    outcomes.append({"tool": tool, "status": status, "data": json["data"],
                                     "executed": True, "duration_ms": 1})

                self.dispatch(SimpleNamespace(
                    request=SimpleNamespace(url=destinations[tool], method="POST", post_data_json=arguments),
                    fulfill=respond,
                ))
            return deliver(outcomes)
        if path == "/api/v1/auth/user":
            if not self.signed_in:
                return deliver(None, status=401)
            return deliver({"id": 1, "name": "Workflow Demo", "email": "demo@example.test", "roles": [self.role], "permissions": self.permissions})
        if path == "/api/v1/auth/logout":
            self.signed_in = False
            return deliver(None)
        if path == "/api/v1/auth/login":
            self.signed_in = True
            return deliver({"id": 1, "name": "Workflow Demo", "email": "demo@example.test", "roles": [self.role], "permissions": self.permissions})
        if path == "/api/v1/ai-conversations":
            if method == "GET":
                return route.fulfill(json={"data": list(reversed(list(self.chats.values()))), "current_page": 1, "last_page": 1})
            chat_id = len(self.chats) + 1
            chat = {"id": chat_id, "title": payload["title"], "revision": 0, "updated_at": "2026-12-01T04:00:00Z",
                    "working_state": {}, "messages": []}
            self.chats[chat_id] = chat
            return deliver(chat, status=201)
        if path.startswith("/api/v1/ai-conversations/"):
            parts = path.split("/")
            chat = self.chats[int(parts[4])]
            if method == "PATCH":
                chat["title"] = payload["title"]
                return deliver(chat)
            if method == "DELETE":
                del self.chats[chat["id"]]
                return route.fulfill(status=204)
            if parts[-1] == "messages":
                assert payload["revision"] == chat["revision"]
                chat["messages"] = [message for message in chat["messages"] if message["turn_id"] != payload["turn_id"]]
                chat["messages"].append({"turn_id": payload["turn_id"], "payload": payload["payload"]})
                chat["working_state"].update(payload.get("working_state", {}))
                chat["revision"] += 1
                return route.fulfill(json={"revision": chat["revision"]})
            return deliver(chat)
        if path == "/api/v1/hardware-compatibility/options":
            return deliver([{"name": name, "category": category, "product_id": index, "catalogue_id": index, "generic": False}
                            for index, (name, category) in enumerate(zip(NAMES, CATEGORIES, strict=True), 1)])
        if path == "/api/v1/hardware-compatibility/validate":
            assert len(payload["items"])
            return deliver({"status": "unknown", "verified": False, "results": [FINDING],
                            "items": [], "pricing": {"mapped_subtotal": "0", "complete": False, "unpriced_lines": 1}})
        if path == "/api/v1/products":
            return deliver(PRODUCTS)
        if path == "/api/v1/products/1":
            return deliver(PRODUCTS[0])
        if path == "/api/v1/warehouses":
            return deliver(WAREHOUSES)
        if path.endswith("/inventory-locations"):
            return deliver(LOCATIONS)
        if path == "/api/v1/sales-orders" and method == "POST":
            assert payload["ai_build_confirmed"] and payload["ai_build_token"] == "alternative-1"
            assert len(payload["items"]) == 7 and all(item["bin_id"] == 7 for item in payload["items"])
            self.sales.append(payload)
            return deliver({"id": 1, "status": "confirmed"}, status=201)
        if path == "/api/v1/pc-builds":
            return deliver([{"id": 1, "number": "PCB-DEMO", "status": "draft", "customer_name": "Demo customer",
                             "budget": "2500.00", "estimated_total": "2100.00", "items": []}])
        if path == "/api/v1/repairs":
            return deliver([REPAIR])
        if path == "/api/v1/hardware-search":
            match = {"hardware_catalogue_id": 1, "name": PRODUCTS[0]["name"], "manufacturer": "AMD", "category": "cpu",
                     "linked_product_id": 1, "sku": "DEMO-1", "selling_price": "300.00", "is_active_offer": True,
                     "in_stock": True, "specifications": {"socket": "AM5"}, "generic_gpu_family": False, "score": 1}
            return deliver([match, {**match, "hardware_catalogue_id": 2, "name": "Reference CPU", "linked_product_id": None,
                                    "sku": None, "selling_price": None, "is_active_offer": None, "in_stock": None}])
        if path == "/api/v1/hardware-compatibility/options":
            return deliver([])
        if path == "/api/v1/pc-build-agent/intake":
            return deliver({"status": "manual_review", "questions": [], "steps": []} if self.offline else {
                "status": "review", "questions": [], "steps": [],
                "requirements": {"max_budget": 2500, "currency": "MYR", "usage": "gaming", "in_stock": True},
            })
        if path == "/api/v1/pc-build-agent/plan":
            assert payload["confirmed"]
            items = [{"product_id": row["id"], "name": row["name"], "sku": row["sku"], "tracking_type": "quantity",
                      "category": category, "quantity": 1, "retained": False, "unit_price": row["selling_price"],
                      "in_stock": True, "specifications": {"verified_from_fixture": True}}
                     for row, category in zip(PRODUCTS, CATEGORIES, strict=True)]
            candidate = {"status": "unknown", "verified": False, "total": "2100.00", "items": items, "findings": [FINDING],
                         "sale_draft": "recommended", "technical_evidence": [SOURCE]}
            return deliver({"status": "candidate", "message": "Review the unresolved checks.", "quotation": candidate, "steps": [],
                            "alternatives": [{**candidate, "sale_draft": "alternative-1"}]})
        if path == "/api/v1/technical-assistant":
            self.contexts.append(payload.get("context"))
            return deliver({"status": "retrieval_only", "claims": [], "sources": [SOURCE]})
        if path == "/api/v1/hardware-catalogue":
            return route.fulfill(json={"data": [{"id": 1, "model": NAMES[0], "vendor": "AMD", "version": "2.3.0",
                "category": "cpu", "mapped_count": int(self.mapped)}], "current_page": 1, "last_page": 1, "total": 1})
        if path == "/api/v1/hardware-catalogue/1":
            products = [{**PRODUCTS[0], "mapped_at": "2026-11-28"}] if self.mapped else []
            return deliver({"part": {"name": NAMES[0], "category": "cpu", "generic": False, "original": {},
                                     "specs": {"socket": "AM5", "power_w": 65}, "evidence": {"verified_at": "2026-11-27"}},
                "source": {"name": "TechFuelHQ", "version": "2.3.0", "url": "https://techfuelhq.com/tools/pc-builder/",
                           "license": "CC BY 4.0", "acquired_on": "2026-11-25", "sha256": "0" * 64}, "products": products})
        if path == "/api/v1/products/1/hardware-mapping":
            if method == "PUT":
                assert payload == {"hardware_catalogue_id": 1, "previous_hardware_catalogue_id": None}
                self.mapped = True
            return deliver({"id": 1, "vendor": "AMD", "model": NAMES[0]} if self.mapped else None)
        if path == "/api/v1/ai-status":
            return deliver({"status": "cooldown", "model": "qwen3:1.7b", "gpu_layers": 0, "concurrency": 1})
        if path == "/api/v1/reports/dashboard":
            return deliver({})
        return deliver([])


def send(scope, message):
    composer = scope.get_by_role("textbox", name="Message AI Assist")
    composer.fill(message)
    composer.press("Enter")


def search(scope):
    send(scope, "AM5 processor")
    expect(scope.get_by_text("Reference CPU", exact=True)).to_be_visible()


def ask(scope):
    send(scope, "Which socket is supported?")
    expect(scope.get_by_text("Answer generation is unavailable. These sources may help.")).to_be_visible()
    expect(scope.get_by_role("link", name=SOURCE["title"])).to_be_visible()


def generate(scope):
    send(scope, "Gaming below RM 2500, in stock only.")
    expect(scope.get_by_label("Primary usage")).to_have_value("gaming")
    scope.get_by_label("I reviewed these requirements").check()
    scope.get_by_role("button", name="Generate build preview").click()
    expect(scope.get_by_text("Purchase subtotal RM 2100.00")).to_be_visible()


def exercise(browser, screenshots, origin):
    fixture = Fixture()
    page = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme="light")
    page.route("**/api/**", fixture.dispatch)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def go(path):
        page.goto(origin + path)

    def capture(name):
        if screenshots:
            page.screenshot(path=screenshots / f"{name}.png", full_page=True)

    go("/modules/products")
    page.get_by_role("button", name="Hardware search").click()
    search(page)
    page.get_by_role("button", name="View product", exact=True).click()
    page.get_by_role("button", name="Ask about this product").click()
    ask(page)
    capture("product-technical-assistant")
    assert fixture.contexts[-1] == {"type": "product", "id": 1}

    go("/modules/purchase-orders")
    page.get_by_role("button", name="New purchase order").click()
    page.get_by_role("button", name="Search by description").click()
    search(page)
    expect(page.get_by_role("button", name="Select Reference CPU")).to_have_count(0)
    page.get_by_role("button", name="Select for this line").click()
    expect(page.get_by_label("Unit cost")).to_have_value("240.00")

    go("/modules/sales-orders")
    page.get_by_role("button", name="New sales order").click()
    page.get_by_role("button", name="Search by description").click()
    search(page)
    page.get_by_role("button", name="Add to order").click()
    expect(page.locator(".sales-order-item")).to_contain_text("Ryzen 5 9600X")
    assert not fixture.sales

    go("/modules/pc-builds")
    page.get_by_role("button", name="New PC build").click()
    page.get_by_role("combobox", name="Component type").select_option("cpu")
    page.get_by_role("button", name="Search by description").click()
    search(page)
    page.get_by_role("button", name="Select for this line").click()
    expect(page.get_by_role("combobox", name="Product", exact=True)).to_have_value("1")
    page.get_by_role("button", name="Cancel", exact=True).click()
    expect(page.get_by_role("button", name="New PC build")).to_be_visible()
    page.get_by_role("button", name="AI build assistant", exact=True).click()
    expect(page.get_by_role("combobox", name="Assistant category")).to_have_value("build")
    generate(page)
    page.get_by_role("button", name=re.compile("Select alternative 1")).click()
    expect(page.get_by_role("button", name=re.compile("Select alternative 1"))).to_be_disabled()
    page.get_by_text("Compatibility findings", exact=True).click()
    expect(page.get_by_text("Exact BIOS version needs review.")).to_be_visible()
    page.get_by_role("separator", name="Resize AI Assist").press("ArrowLeft")
    expect(page.get_by_role("separator", name="Resize AI Assist")).to_have_attribute("aria-valuenow", "440")
    page.get_by_role("button", name="Close assistant").click()
    page.get_by_role("button", name="AI Assist", exact=True).click()
    expect(page.get_by_text("Purchase subtotal RM 2100.00")).to_be_visible()
    drawer = page.get_by_role("dialog", name="AI Assist")
    expect(drawer).to_be_visible()
    assert drawer.evaluate("(node) => node.scrollWidth <= node.clientWidth + 1")
    drawer.get_by_text("Gaming below RM 2500, in stock only.", exact=True).locator("..").evaluate("(node) => node.scrollIntoView({block: 'start'})")
    capture("ai-assist-light")
    page.get_by_role("button", name="Switch to dark mode").click()
    drawer.get_by_text("Gaming below RM 2500, in stock only.", exact=True).locator("..").evaluate("(node) => node.scrollIntoView({block: 'start'})")
    capture("ai-assist-dark")
    page.get_by_role("button", name="Use selected build in sales draft").click()
    expect(page.get_by_role("dialog", name="Review AI sales draft")).to_be_visible()
    expect(page.get_by_role("button", name="Create order")).to_be_disabled()
    warehouses = page.get_by_role("combobox", name="Warehouse", exact=True)
    expect(warehouses).to_have_count(7)
    for field in warehouses.all():
        field.select_option("1")
    locations = page.get_by_role("combobox", name="Inventory location")
    expect(locations).to_have_count(7)
    for field in locations.all():
        expect(field).to_have_value("7")
    approval = page.get_by_label(re.compile("I reviewed the parts"))
    approval.scroll_into_view_if_needed()
    capture("sales-draft")
    assert not fixture.sales
    approval.check()
    page.get_by_role("button", name="Create order").click()
    expect(page.get_by_role("dialog", name="Review AI sales draft")).to_have_count(0)
    assert len(fixture.sales) == 1

    go("/modules/sales-orders")
    fixture.offline = True
    page.get_by_role("button", name="AI-assisted sale").click()
    page.get_by_role("combobox", name="Assistant task").select_option("build")
    send(page, "Gaming below RM 2500")
    expect(page.get_by_text(re.compile("Local extraction is unavailable"))).to_be_visible()
    page.get_by_label("Primary usage").fill("gaming")
    page.get_by_label(re.compile("Maximum budget")).fill("2500")
    page.get_by_label(re.compile("Stock requirement")).select_option("true")
    page.get_by_label("I reviewed these requirements").check()
    page.get_by_role("button", name="Generate build preview").click()
    expect(page.get_by_text("Purchase subtotal RM 2100.00")).to_be_visible()

    page.get_by_role("button", name="Close assistant").click()
    page.get_by_text("Services", exact=True).first.click()
    page.get_by_role("link", name="Repair Jobs", exact=True).click()
    page.get_by_role("button", name="AI Assist", exact=True).click()
    expect(page.get_by_role("combobox", name="Assistant category")).to_have_value("repair")
    expect(page.get_by_text("Purchase subtotal RM 2100.00")).to_be_visible()
    page.get_by_role("button", name="Close assistant").click()
    go("/modules/repairs")
    page.get_by_role("button", name="Ask about repair hardware").click()
    ask(page)
    expect(page.get_by_text(re.compile("Reference guidance"))).to_be_visible()
    assert fixture.contexts[-1] == {"type": "repair", "id": 2}
    capture("repair-technical-assistant")

    go("/hardware-catalogue")
    page.get_by_role("button", name="Review", exact=True).click()
    expect(page.get_by_text("Catalogue only. No business product is linked.")).to_be_visible()
    page.get_by_role("dialog", name="Review hardware record").get_by_role("combobox", name="Product", exact=True).select_option("1")
    page.get_by_role("button", name="Link product").click()
    expect(page.get_by_text("Mapping updated.")).to_be_visible()
    expect(page.get_by_role("button", name="Unlink DEMO-1")).to_be_visible()
    capture("hardware-catalogue")

    go("/ai-configuration")
    expect(page.get_by_text("CPU only")).to_be_visible()
    expect(page.get_by_text(re.compile("Provider cooling down"))).to_be_visible()
    go("/modules/pc-builds")
    page.get_by_role("button", name="Validate configuration").click()
    drawer = page.get_by_role("dialog", name="AI Assist")
    drawer.get_by_role("button", name="Select components").click()
    drawer.get_by_role("combobox", name="Component 1").select_option("product:1")
    drawer.get_by_role("button", name="Validate configuration").click()
    expect(drawer.get_by_text("Exact BIOS version needs review.")).to_be_visible()
    drawer.get_by_role("button", name="Close assistant").click()
    page.get_by_role("button", name="Account menu").click()
    page.get_by_role("menuitem", name="Sign out").click()
    expect(page).to_have_url(re.compile("/login"))
    expect(page.get_by_role("button", name="AI Assist", exact=True)).to_have_count(0)
    fixture.signed_in = True
    fixture.role, fixture.permissions = "staff", ["sales.create"]
    go("/ai-configuration")
    expect(page).to_have_url(re.compile("/dashboard$"))
    go("/modules/sales-orders")
    expect(page.get_by_role("button", name="AI-assisted sale")).to_have_count(0)
    fixture.role, fixture.permissions = "admin", PERMISSIONS
    page.set_viewport_size({"width": 390, "height": 844})
    go("/modules/products")
    page.get_by_role("button", name="AI Assist", exact=True).click()
    drawer = page.get_by_role("dialog", name="AI Assist")
    expect(drawer).to_be_visible()
    assert drawer.evaluate("(node) => node.getBoundingClientRect().width <= innerWidth && node.scrollWidth <= node.clientWidth + 1")
    page.get_by_role("textbox", name="Message AI Assist").press("Escape")
    expect(drawer).not_to_be_visible()
    page.set_viewport_size({"width": 1440, "height": 1000})
    go("/modules/products")
    page.get_by_role("button", name="AI Assist", exact=True).click()
    panel = page.get_by_role("dialog", name="AI Assist")
    send(panel, "Find an AM5 processor")
    expect(panel.get_by_text("Reference CPU")).to_be_visible()
    history = panel.get_by_role("button", name="Conversation history")
    expect(history).to_be_enabled()
    history.click()
    panel.get_by_role("button", name="Rename conversation").click()
    panel.get_by_label("Conversation title").fill("AM5 shortlist")
    panel.get_by_role("button", name="Save title").click()
    expect(panel.locator(".ai-assist-context", has_text="AM5 shortlist")).to_be_visible()
    if page.get_by_role("button", name="Switch to light mode").count():
        page.get_by_role("button", name="Switch to light mode").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.evaluate("() => document.getAnimations().forEach(animation => animation.finish())")
    expect(panel.get_by_role("list", name="Tool results")).to_contain_text("Product search")
    send(panel, "Compare the first two results")
    expect(panel.get_by_role("table").get_by_role("columnheader", name="Reference CPU")).to_be_visible()
    expect(panel.get_by_role("list", name="Tool results").last).to_contain_text("Hardware comparison")
    capture("conversation-light")
    page.get_by_role("button", name="Switch to dark mode").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    page.evaluate("() => document.getAnimations().forEach(animation => animation.finish())")
    capture("conversation-dark")
    page.reload()
    page.get_by_role("button", name="AI Assist", exact=True).click()
    panel.get_by_role("button", name="Conversation history").click()
    panel.get_by_role("button", name=re.compile("AM5 shortlist")).click()
    expect(panel.get_by_text("Find an AM5 processor")).to_be_visible()
    expect(panel.get_by_text("Saved results.", exact=False)).to_be_visible()
    send(panel, "Limit the price to RM800")
    expect(panel.get_by_text("max price: 800", exact=False)).to_be_visible()
    expect(panel.get_by_role("button", name="Clear chat")).to_be_enabled()
    panel.get_by_role("button", name="Clear chat").click()
    panel.get_by_role("button", name="Delete conversation").click()
    expect(panel.get_by_text("Find an AM5 processor")).to_have_count(0)
    assert not errors, errors
    print("Browser workflows passed with mocked API responses.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", type=Path, required=True)
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--origin", default=ORIGIN)
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=str(args.chromium), headless=True)
        exercise(browser, args.screenshots, args.origin)


if __name__ == "__main__":
    main()
