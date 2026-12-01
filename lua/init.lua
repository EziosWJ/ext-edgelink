-- EdgeLink Workbench same-origin Lua proxy.
--
-- GoDesk serves this plugin at /extensions/<id>/web/ and its Lua routes at
-- /extensions/<id>/api/. The browser therefore calls ../api/<path>, and this
-- entry forwards each request to the EdgeLink Core at the configured
-- coreApiUrl (loopback by default). Core owns validation, publication,
-- auditing and all runtime state; the plugin never writes the database.

local DEFAULT_CORE_URL = "http://127.0.0.1:8080"
-- Reads must fail fast so an unavailable Core is reported as offline instead
-- of stalling the UI; mutations (publish can wait for in-flight controls) get
-- the longer budget.
local READ_TIMEOUT_MS = 4000
local WRITE_TIMEOUT_MS = 15000

local function core_base()
  local configured = host.config.get("coreApiUrl")
  if type(configured) ~= "string" or configured == "" then
    configured = DEFAULT_CORE_URL
  end
  configured = configured:gsub("%s+", "")
  if not configured:match("^https?://") then
    return nil, "coreApiUrl must start with http:// or https://"
  end
  return (configured:gsub("/+$", ""))
end

local function url_encode(value)
  return (tostring(value):gsub("([^%w%-%._~])", function(char)
    return string.format("%%%02X", string.byte(char))
  end))
end

local function query_string(query)
  if type(query) ~= "table" then
    return ""
  end
  local parts = {}
  for key, value in pairs(query) do
    if value ~= nil and value ~= "" then
      parts[#parts + 1] = url_encode(key) .. "=" .. url_encode(value)
    end
  end
  if #parts == 0 then
    return ""
  end
  return "?" .. table.concat(parts, "&")
end

local function json_error(status, code, message)
  return {
    status = status,
    headers = { ["content-type"] = "application/json; charset=utf-8" },
    body = host.json.encode({
      error = { code = code, message = message, details = {} },
    }),
  }
end

local function proxy(request, path, method)
  local base, config_error = core_base()
  if not base then
    return json_error(500, "INVALID_CONFIGURATION", config_error)
  end

  local headers = { ["accept"] = "application/json" }
  local body = request.body
  if type(body) == "string" and body ~= "" then
    headers["content-type"] = request.headers["content-type"] or "application/json"
  end

  local request_method = method or request.method
  local options = {
    url = base .. "/api/v1" .. path .. query_string(request.query),
    method = request_method,
    headers = headers,
    timeoutMs = request_method == "GET" and READ_TIMEOUT_MS or WRITE_TIMEOUT_MS,
  }
  if type(body) == "string" and body ~= "" then
    options.body = body
  end

  local response, err = host.http.request(options)
  if not response then
    return json_error(502, "CORE_OFFLINE", "EdgeLink Core is unreachable: " .. tostring(err))
  end

  return {
    status = response.status,
    headers = {
      ["content-type"] = response.headers["content-type"] or "application/json; charset=utf-8",
    },
    body = response.body or "",
  }
end

local routes = {
  { "GET", "/health" },
  { "GET", "/metrics" },
  { "GET", "/devices/status" },
  { "GET", "/points" },
  { "GET", "/faults" },
  { "GET", "/controls" },
  { "POST", "/controls/execute" },
  { "GET", "/history" },
  { "GET", "/config/active" },
  { "GET", "/config/draft" },
  { "PUT", "/config/draft" },
  { "POST", "/config/draft/validate" },
  { "POST", "/config/draft/diff" },
  { "POST", "/config/publish" },
  { "GET", "/config/revisions" },
  { "GET", "/config/export" },
  { "POST", "/config/import" },
  { "GET", "/diagnostics/frames" },
  { "POST", "/diagnostics/manual-tx" },
  { "POST", "/diagnostics/capture/start" },
  { "POST", "/diagnostics/capture/stop" },
}

for _, route in ipairs(routes) do
  local route_method = route[1]
  local route_path = route[2]
  host.app.route(route_method, route_path, function(request)
    return proxy(request, route_path, route_method)
  end)
end

host.app.route("GET", "/controls/{exec_id}", function(request)
  return proxy(request, "/controls/" .. url_encode(request.params.exec_id), "GET")
end)

host.app.route("GET", "/config/revisions/{revision}", function(request)
  return proxy(request, "/config/revisions/" .. url_encode(request.params.revision), "GET")
end)

host.app.route("POST", "/config/rollback/{revision}", function(request)
  return proxy(request, "/config/rollback/" .. url_encode(request.params.revision), "POST")
end)

host.app.on("start", function()
  local base, err = core_base()
  print("EdgeLink Workbench proxy started (core=" .. tostring(base or err) .. ")")
end)

host.app.on("stop", function()
  print("EdgeLink Workbench proxy stopping")
end)
