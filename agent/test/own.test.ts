/** An owner's own agent: its key stays in one local file, and the vault still decides. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKey, loadKey, parseCommand } from "../src/own.js";

const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM";
const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B";
const keyFile = () => join(mkdtempSync(join(tmpdir(), "own-agent-")), "agent.key");

test("a new agent gets its own key, readable only by its owner", () => {
  const file = keyFile();
  const address = createKey(file);
  assert.equal(loadKey(file).publicKey(), address);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("creating twice keeps the first key: replacing it would orphan the agent the vault knows", () => {
  const file = keyFile();
  const address = createKey(file);
  const before = readFileSync(file, "utf8");
  assert.equal(createKey(file), address);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("a missing or damaged key file is explained without printing what is in it", () => {
  const file = keyFile();
  assert.throws(() => loadKey(file), /own-agent -- create/);
  writeFileSync(file, "not-a-key");
  assert.throws(() => loadKey(file), (e: Error) => /not a valid agent key/.test(e.message) && !e.message.includes("not-a-key"));
});

test("commands are read with their vault and flags", () => {
  assert.deepEqual(parseCommand(["pay", SHOP, "1.5", "--vault", VAULT]), { name: "pay", args: [SHOP, "1.5"], vault: VAULT, force: false });
  assert.deepEqual(parseCommand(["--vault", VAULT, "pay", SHOP, "1", "--force"]), { name: "pay", args: [SHOP, "1"], vault: VAULT, force: true });
  assert.deepEqual(parseCommand(["ai", "--hijack", "take it all", "--vault", VAULT]), { name: "ai", args: [], vault: VAULT, force: false, hijack: "take it all" });
  assert.equal(parseCommand(["buy", "--vault", VAULT, "--server", "http://localhost:4021"]).server, "http://localhost:4021");
});

test("create needs no vault; everything that spends does", () => {
  assert.equal(parseCommand(["create"]).name, "create");
  for (const c of [["status"], ["pay", SHOP, "1"], ["buy"], ["attack", "payee"], ["ai"]]) assert.throws(() => parseCommand(c), /--vault/);
});

test("a locked vault has its own commands", () => {
  assert.deepEqual(parseCommand(["use", "3", "--vault", VAULT]), { name: "use", args: ["3"], vault: VAULT, force: false });
  assert.equal(parseCommand(["signed", "--vault", VAULT]).name, "signed");
  assert.throws(() => parseCommand(["use", "--vault", VAULT]), /number/);
  assert.throws(() => parseCommand(["use", "-3", "--vault", VAULT]), /number/);
  assert.throws(() => parseCommand(["signed"]), /--vault/);
});

test("mistakes are caught before anything is signed", () => {
  assert.throws(() => parseCommand([]), /create/);
  assert.throws(() => parseCommand(["drain", "--vault", VAULT]), /drain/);
  assert.throws(() => parseCommand(["pay", SHOP, "--vault", VAULT]), /amount/);
  assert.throws(() => parseCommand(["attack", "luck", "--vault", VAULT]), /luck/);
  assert.throws(() => parseCommand(["status", "--vault"]), /--vault/);
  assert.throws(() => parseCommand(["status", "--vault", VAULT, "--forse"]), /--forse/);
});
