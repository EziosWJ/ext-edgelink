-- EdgeLink Workbench — phase 1 plugin entry placeholder.
--
-- The phase 1 web UI runs entirely against its local mock data adapter. This
-- Lua entry deliberately contains no collection, scheduling, or control
-- logic; it only keeps the Lua + Web plugin package structurally valid and
-- exposes a read-only health probe for host smoke checks.

host.app.on("start", function()
  print("EdgeLink Workbench started (phase 1 mock UI)")
end)

host.app.on("stop", function()
  print("EdgeLink Workbench stopping")
end)

host.app.route("GET", "/health", function()
  return {
    status = 200,
    headers = { ["content-type"] = "application/json; charset=utf-8" },
    body = host.json.encode({
      ok = true,
      phase = 1,
      mock = true,
      service = "ext-edgelink",
    }),
  }
end)
