"""Weather MCP Server (stdio)

Exposes OpenWeatherMap-backed tools over Model Context Protocol.
"""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any, Dict, List, Optional

import httpx
import certifi
from dotenv import load_dotenv

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.server.models import InitializationOptions
from mcp.types import (
    CallToolResult,
    ServerCapabilities,
    TextContent,
    Tool,
    ToolsCapability,
)


_ENV_PATH = os.path.join(os.path.dirname(__file__), ".env")
load_dotenv(dotenv_path=_ENV_PATH)

API_KEY = os.getenv("OPENWEATHER_API_KEY", "").strip()
BASE_URL = "https://api.openweathermap.org/data/2.5"
BASE_URL_HTTP_FALLBACK = "http://api.openweathermap.org/data/2.5"

server = Server("weather-mcp-server")


def _json_text(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _human_error(prefix: str, detail: str) -> str:
    return f"{prefix}: {detail}".strip()


def _map_owm_error(status_code: int, payload: Any) -> str:
    # OpenWeatherMap errors often include: {"cod": "401", "message": "Invalid API key"}
    message = None
    try:
        if isinstance(payload, dict):
            message = payload.get("message")
    except Exception:
        message = None

    if status_code == 401:
        return _human_error("OpenWeatherMap authentication error", message or "Invalid API key")
    if status_code == 404:
        return _human_error("City not found", message or "No matching location")
    if status_code == 429:
        return _human_error("OpenWeatherMap rate limit", message or "Too many requests")
    return _human_error("OpenWeatherMap API error", message or f"HTTP {status_code}")


async def _owm_get(path: str, params: Dict[str, Any]) -> Any:
    if not API_KEY:
        raise RuntimeError("OPENWEATHER_API_KEY is not set. Add it to .env")

    merged = {**params, "appid": API_KEY, "units": "metric"}

    timeout = httpx.Timeout(10.0, connect=5.0)

    async def do_request(*, base_url: str, verify: bool | str):
        async with httpx.AsyncClient(timeout=timeout, verify=verify) as client:
            return await client.get(f"{base_url}/{path}", params=merged)

    try:
        resp = await do_request(base_url=BASE_URL, verify=certifi.where())
    except httpx.ConnectTimeout:
        raise RuntimeError("Network timeout while connecting to OpenWeatherMap")
    except httpx.ReadTimeout:
        raise RuntimeError("Network timeout while reading from OpenWeatherMap")
    except httpx.RequestError as e:
        # Some Windows environments miss corporate/root CAs, causing CERTIFICATE_VERIFY_FAILED.
        # As a pragmatic fallback, retry once with verification disabled.
        msg = str(e)
        if "CERTIFICATE_VERIFY_FAILED" in msg:
            try:
                # First retry: keep HTTPS but disable verification.
                resp = await do_request(base_url=BASE_URL, verify=False)
            except Exception:
                # Second retry: use plain HTTP (some corporate TLS interception breaks Python SSL).
                try:
                    resp = await do_request(base_url=BASE_URL_HTTP_FALLBACK, verify=False)
                except Exception:
                    raise RuntimeError(f"Network error contacting OpenWeatherMap: {e}")
        else:
            raise RuntimeError(f"Network error contacting OpenWeatherMap: {e}")

    if resp.status_code != 200:
        try:
            payload = resp.json()
        except Exception:
            payload = resp.text
        raise RuntimeError(_map_owm_error(resp.status_code, payload))

    return resp.json()


def _format_current_weather(data: Dict[str, Any]) -> Dict[str, Any]:
    weather_list = data.get("weather") or []
    weather_desc = None
    if isinstance(weather_list, list) and weather_list:
        weather_desc = (weather_list[0] or {}).get("description")

    return {
        "city": data.get("name"),
        "country": (data.get("sys") or {}).get("country"),
        "temperature_c": (data.get("main") or {}).get("temp"),
        "feels_like_c": (data.get("main") or {}).get("feels_like"),
        "humidity_percent": (data.get("main") or {}).get("humidity"),
        "wind_speed_mps": (data.get("wind") or {}).get("speed"),
        "description": weather_desc,
    }


def _format_forecast_list(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    items = data.get("list") or []
    result: List[Dict[str, Any]] = []
    if not isinstance(items, list):
        return result
    for it in items:
        main = it.get("main") or {}
        weather_list = it.get("weather") or []
        desc = None
        if isinstance(weather_list, list) and weather_list:
            desc = (weather_list[0] or {}).get("description")
        result.append(
            {
                "datetime": it.get("dt_txt") or it.get("dt"),
                "temp_c": main.get("temp"),
                "feels_like_c": main.get("feels_like"),
                "description": desc,
            }
        )
    return result


@server.list_tools()
async def list_tools() -> List[Tool]:
    return [
        Tool(
            name="get_current_weather",
            description="Get current weather by city name.",
            inputSchema={
                "type": "object",
                "properties": {"city": {"type": "string", "description": "City name"}},
                "required": ["city"],
            },
        ),
        Tool(
            name="get_weather_forecast",
            description="Get multi-day forecast (3-hour interval entries) for a city.",
            inputSchema={
                "type": "object",
                "properties": {
                    "city": {"type": "string", "description": "City name"},
                    "days": {
                        "type": "number",
                        "description": "Number of days (1-5)",
                        "default": 5,
                        "minimum": 1,
                        "maximum": 5,
                    },
                },
                "required": ["city"],
            },
        ),
        Tool(
            name="get_weather_by_coordinates",
            description="Get current weather by latitude/longitude.",
            inputSchema={
                "type": "object",
                "properties": {
                    "lat": {"type": "number", "description": "Latitude"},
                    "lon": {"type": "number", "description": "Longitude"},
                },
                "required": ["lat", "lon"],
            },
        ),
    ]


@server.call_tool()
async def call_tool(name: str, arguments: Dict[str, Any]) -> CallToolResult:
    """Tool execution.

    Return content as JSON strings in text blocks.
    """
    try:
        if name == "get_current_weather":
            city = str(arguments.get("city", "")).strip()
            if not city:
                raise RuntimeError("Missing required argument: city")

            data = await _owm_get("weather", {"q": city})
            payload = _format_current_weather(data)
            return CallToolResult(content=[TextContent(type="text", text=_json_text(payload))])

        if name == "get_weather_forecast":
            city = str(arguments.get("city", "")).strip()
            if not city:
                raise RuntimeError("Missing required argument: city")

            days_raw = arguments.get("days", 5)
            try:
                days = int(days_raw)
            except Exception:
                days = 5
            days = max(1, min(days, 5))

            # OpenWeatherMap forecast is 3-hourly; 8 entries/day.
            cnt = days * 8
            data = await _owm_get("forecast", {"q": city, "cnt": cnt})
            payload = {
                "city": (data.get("city") or {}).get("name") or city,
                "country": (data.get("city") or {}).get("country"),
                "days": days,
                "entries": _format_forecast_list(data),
            }
            return CallToolResult(content=[TextContent(type="text", text=_json_text(payload))])

        if name == "get_weather_by_coordinates":
            if "lat" not in arguments or "lon" not in arguments:
                raise RuntimeError("Missing required arguments: lat, lon")

            try:
                lat = float(arguments.get("lat"))
                lon = float(arguments.get("lon"))
            except Exception:
                raise RuntimeError("Invalid coordinates. lat and lon must be numbers")

            data = await _owm_get("weather", {"lat": lat, "lon": lon})
            payload = _format_current_weather(data)
            return CallToolResult(content=[TextContent(type="text", text=_json_text(payload))])

        return CallToolResult(
            content=[TextContent(type="text", text=_human_error("Unknown tool", name))],
            isError=True,
        )

    except Exception as e:
        # Return a clear, human-readable error string
        return CallToolResult(
            content=[TextContent(type="text", text=str(e))],
            isError=True,
        )


async def main() -> None:
    # Stdio server runs silently (no stdout noise). Any diagnostic should go to stderr.
    async with stdio_server() as (read_stream, write_stream):
        init_options = InitializationOptions(
            server_name="weather-mcp-server",
            server_version="1.0.0",
            capabilities=ServerCapabilities(tools=ToolsCapability()),
        )
        await server.run(read_stream, write_stream, init_options)


if __name__ == "__main__":
    asyncio.run(main())
