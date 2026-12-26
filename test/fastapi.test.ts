import { describe, expect, it } from "vitest";
import { checkContract, routesOf } from "../src/core/contract/check.js";
import { scanSource } from "../src/core/contract/frontend.js";
import { readFastApi } from "../src/core/fastapi.js";
import { fit, project, seen, type Files } from "./fit-helpers.js";

const F = "from fastapi import APIRouter, Body, Depends, FastAPI, Request\nfrom pydantic import BaseModel, ConfigDict, Field\nfrom typing import Annotated, Generic, List, Literal, Optional, TypeVar\n";
const read = (files: Files) => readFastApi(Object.entries(files).map(([file, text]) => ({ file, text: text! })));
const paths = (files: Files) => read(files).endpoints.map((e) => `${e.method} ${e.path}`);
const one = (text: string) => read({ "main.py": `${F}app = FastAPI()\n${text}` }).endpoints[0]!;

describe("FastAPI: where routes are", () => {
  it("through include_router, prefixes, other files and packages", () => {
    const files = {
      "backend/app/main.py": `${F}from app.api import router as api\nfrom app.core.config import settings\nfrom .admin import admin_app\napp = FastAPI()\napp.include_router(api, prefix=settings.API)\napp.mount("/admin", admin_app)\napp.mount("/static", StaticFiles(directory="x"))\n\n@app.get("/health")\ndef health(): return {"ok": True}\n`,
      "backend/app/core/config.py": 'from pydantic_settings import BaseSettings\nclass Settings(BaseSettings):\n    API: str = "/api/v1"\nsettings = Settings()\n',
      "backend/app/admin.py": 'from fastapi import FastAPI\nadmin_app = FastAPI()\n@admin_app.post("/stop")\ndef stop(): ...\n',
      "backend/app/api/__init__.py": `${F}from . import users\nfrom app.api.items import router as items\nPRE = "/shop"\nrouter = APIRouter()\nrouter.include_router(users.router, prefix="/users")\nfor r in [items]:\n    router.include_router(r, prefix=f"{PRE}/items")\n`,
      "backend/app/api/users.py": `${F}router = APIRouter()\n@router.get("")\nasync def all(): ...\n@router.get("/{user_id}")\nasync def one(user_id: int): ...\n`,
      "backend/app/api/items.py": `${F}router = APIRouter(prefix="/x")\n@router.api_route("/{id:int}", methods=["PUT", "PATCH"])\ndef put(id): ...\n@router.get("/files/{path:path}")\ndef files(path): ...\ndef last(): ...\nrouter.add_api_route("/last", last, methods=["GET"])\n`,
    };
    const r = read(files);
    expect(r.unread).toEqual([]);
    expect(r.endpoints.map((e) => `${e.method} ${e.path}`).sort()).toEqual([
      "GET /api/v1/shop/items/x/files/*path", "GET /api/v1/shop/items/x/last", "GET /api/v1/users", "GET /api/v1/users/{user_id}", "GET /health",
      "PATCH /api/v1/shop/items/x/{id}", "POST /admin/stop", "PUT /api/v1/shop/items/x/{id}",
    ]);
  });

  it("an app made in a function, a router of its own class, routes in a class", () => {
    expect(paths({
      "a.py": 'from fastapi import FastAPI, APIRouter\nfrom b import UserRouter, get_router\nrouter = UserRouter(prefix="/shared")\n\n@controller(router)\nclass C:\n    @router.get("/a")\n    def a(self): ...\n\ndef create_app():\n    app = FastAPI()\n    app.include_router(router)\n    app.include_router(get_router(), prefix="/made")\n    return app\n',
      "b.py": 'from fastapi import APIRouter\nclass UserRouter(APIRouter):\n    pass\n\ndef get_router():\n    router = APIRouter()\n    @router.delete("/b")\n    def b(): ...\n    return router\n',
    }).sort()).toEqual(["DELETE /made/b", "GET /shared/a"]);
  });

  it("says what it cannot know", () => {
    const r = read({ "main.py": `${F}import os\nfrom shop import router as shop\napp = FastAPI()\nr1 = APIRouter()\nr2 = APIRouter()\napp.include_router(r1, prefix=make())\napp.include_router(shop)\n@r1.get("/a")\ndef a(): ...\n@r2.get("/b")\ndef b(): ...\n@app.get(f"/x/{make()}")\ndef c(): ...\n` });
    expect(r.endpoints.map((e) => e.path)).toEqual(["/b"]);
    expect(r.unread.map((u) => `${u.line} ${u.reason.slice(0, 48)}`)).toEqual(["9 r1 is included under a computed prefix, so chang", "10 shop comes from a package, so changehop does not", "15 a route has a computed path, so changehop does n", '8 router "r2" in main.py is never mounted where ch']);
    expect(routesOf([{ file: "main.py", text: `${F}r = APIRouter(prefix=p())\n@r.get("/a")\ndef a(): ...\n` }]).unread[0]!.affects).toBe("paths");
  });

  it("no FastAPI, no routes", () => {
    expect(paths({ "a.py": 'from flask import Flask\napp = Flask(__name__)\n@app.get("/a")\ndef a(): ...\n' })).toEqual([]);
  });
});

describe("FastAPI: the fields", () => {
  it.each([
    ["parents, lists, both spellings of optional, words", 'class Base(BaseModel):\n    id: int\n    name: str | None = None\nclass Tag(BaseModel):\n    word: Literal["a", "b"]\nclass Item(Base):\n    tags: List[Tag] = []\n    owner: Optional["Base"]\n    _private: int = 0\n@app.get("/i", response_model=list[Item])\ndef i(): ...', 'Array<{ id: number; name: string | null; tags: Array<{ word: "a" | "b" }>; owner: { id: number; name: string | null } | null }>'],
    ["the function's own type, and an enum", 'import enum\nclass K(str, enum.Enum):\n    A = "a"\nclass Item(BaseModel):\n    kind: K\n    at: datetime\n@app.get("/i")\nasync def i() -> Item: ...', "{ kind: string; at: string }"],
    ["other names for JSON", 'def to_camel(s): ...\nclass B(BaseModel):\n    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)\nclass Item(B):\n    full_name: str\n    size: int = Field(alias="Size")\n    secret: str = Field(exclude=True)\n@app.get("/i", response_model=Item)\ndef i(): ...', "{ fullName: string; Size: number }"],
    ["a page of something", 'T = TypeVar("T")\nclass Page(BaseModel, Generic[T]):\n    items: list[T]\n    total: int\nclass Item(BaseModel):\n    id: int\n@app.get("/i", response_model=Page[Item])\ndef i(): ...', "{ items: Array<{ id: number }>; total: number }"],
    ["a page of something, as Python 3.12 writes it", 'class Page[T: BaseModel](BaseModel):\n    items: list[T]\nclass Item(BaseModel):\n    id: int\nclass Items(Page[Item]):\n    n: int\n@app.get("/i", response_model=Items)\ndef i(): ...', "{ items: Array<{ id: number }>; n: number }"],
    ["empty ones left out", 'class Item(BaseModel):\n    id: int\n@app.get("/i", response_model=Item, response_model_exclude_none=True)\ndef i(): ...', "{ id?: number }"],
    ["no type, but written out", '@app.get("/i")\ndef i():\n    rows = load()\n    return {"items": [{"id": r.id, "n": 1} for r in rows], "ok": True}', "{ items: Array<{ id: unknown; n: number }>; ok: boolean }"],
    ["nothing", '@app.delete("/i", status_code=status.HTTP_204_NO_CONTENT)\ndef i(): ...', "none"],
    ["itself inside itself", 'class Node(BaseModel):\n    id: int\n    kids: list["Node"] = []\n@app.get("/i", response_model=Node)\ndef i(): ...', "{ id: number; kids: Array<Node> }"],
  ])("answer: %s", (_, text, shape) => {
    expect(one(text)).toMatchObject({ response: shape, why: null });
  });

  it.each([
    ["extra", 'class Item(BaseModel):\n    model_config = ConfigDict(extra="allow")\n    id: int\n@app.get("/i", response_model=Item)\ndef i(): ...', 'Item takes any other field, too (extra="allow")'],
    ["a parent it does not have", 'from shop import Base\nclass Item(Base, BaseModel):\n    id: int\n@app.get("/i", response_model=Item)\ndef i(): ...', null],
    ["a dict", '@app.get("/i")\ndef i() -> dict: ...', "its answer is declared as dict, which names no fields"],
    ["not written out", '@app.get("/i")\ndef i():\n    d = {"a": 1}\n    d["b"] = 2\n    return d', "the route gives no type for its answer (response_model), and what it returns is not written out there"],
  ])("answer that is not known: %s", (_, text, why) => {
    const e = one(text);
    expect(e.response).toBeNull();
    if (why) expect(e.why).toBe(why);
  });

  it.each([
    ["one class", 'class New(BaseModel):\n    name: str\n    note: str | None = None\n    n: int = Field(..., gt=0)\n    k: int = Field(3)\nDb = Annotated[Session, Depends(get_db)]\n@app.post("/i")\ndef i(db: Db, new: New, q: int = 1): ...', "{ name: string; note?: string | null; n: number; k?: number }"],
    ["two classes", 'class A(BaseModel):\n    x: int\n@app.post("/i")\ndef i(a: A, b: A = None, c: int = Body(...)): ...', "{ a: { x: number }; b?: { x: number }; c: number }"],
    ["nothing", '@app.post("/i")\ndef i(q: int): ...', "none"],
    ["read by hand", '@app.post("/i")\nasync def i(request: Request): ...', null],
    ["any dict", '@app.post("/i")\nasync def i(data: dict): ...', null],
  ])("request: %s", (_, text, shape) => {
    expect(one(text).request).toBe(shape);
  });
});

describe("FastAPI: the frontend's calls", () => {
  const api = `${F}app = FastAPI()\nclass New(BaseModel):\n    name: str\n    size: int\nclass Item(BaseModel):\n    id: int\n    name: str\n@app.get("/api/items/{item_id}", response_model=Item)\ndef one(item_id: int): ...\n@app.post("/api/items", response_model=Item)\ndef new(new: New): ...\n@app.get("/api/files/{p:path}")\ndef files(p: str): ...\n@app.get("/{rest:path}")\ndef page(rest: str): ...\n`;
  it("wrong paths, methods and fields", () => {
    const text = 'export async function go(id) {\n  const item = await (await fetch(`/api/items/${id}`)).json();\n  item.title;\n  item.name;\n  await fetch("/api/items", { method: "POST", body: JSON.stringify({ name: "a" }) });\n  await fetch("/api/files/a/b/c.txt");\n  await fetch("/api/orders" + (id ? `/${id}` : ""));\n  await fetch(`/api/items${id ? `/${id}` : ""}`);\n  await fetch("/api/items", { method: "PUT" });\n}\n';
    const { routes, unread } = routesOf([{ file: "main.py", text: api }]);
    const r = checkContract({ scans: [{ file: "a.js", scan: scanSource("a.js", text), lines: text.split("\n") }], routes, unread, shapes: [], frontendFiles: ["a.js"], backendFiles: ["main.py"], skipped: [] });
    expect(r.problems.map((p) => `${p.line} ${p.kind} ${p.field ?? p.endpoint}`)).toEqual(["3 unknown-field title", "5 missing-request-field size", "7 wrong-path GET /api/…", "9 wrong-method PUT /api/items"]);
  });

  it("fit: a field one branch renames in a class of another file, which the other branch newly shows", () => {
    const base = {
      "backend/main.py": "from fastapi import FastAPI\nfrom routes import router\napp = FastAPI()\napp.include_router(router, prefix=\"/api\")\n",
      "backend/routes.py": 'from fastapi import APIRouter\nfrom models import Item\nrouter = APIRouter()\n@router.get("/items/{id}", response_model=Item)\ndef one(id: int): ...\n',
      "backend/models.py": "from pydantic import BaseModel\nclass Item(BaseModel):\n    id: int\n    name: str\n",
      "web/api.ts": "export {};\n",
    };
    const show = "export async function title(id: number) {\n  const res = await fetch(`/api/items/${id}`);\n  const item = await res.json();\n  return item.name;\n}\n";
    const ann = { "backend/models.py": base["backend/models.py"].replace("name", "title") };
    const r = fit(project(base, ann, { "web/show.ts": show }), "ann", "bob");
    expect(seen(r)).toEqual(["break unknown-field web/show.ts:4"]);
    expect(r.findings[0]).toMatchObject({ by: "bob", other: "ann" });
    expect(seen(fit(project(base, { "backend/main.py": base["backend/main.py"].replace("/api", "/v2") }, { "web/show.ts": show }), "ann", "bob"))).toEqual(["break wrong-path web/show.ts:2"]);
  });
});
