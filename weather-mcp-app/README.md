# Weather MCP App

A weather application that uses Model Context Protocol (MCP) to provide weather information through an AI-powered interface.

## Prerequisites

- **Node.js 18+** and **npm** - [Download](https://nodejs.org)
- **Python 3.9+** with **pip** - [Download](https://python.org)
- **OpenWeatherMap API key** - Get one free at [OpenWeatherMap](https://openweathermap.org/api)
- **Anthropic API key** - Get one at [Anthropic](https://console.anthropic.com)

## Quick Start (Cross-Platform)

The application now includes a cross-platform script that works on **macOS, Linux, and Windows** (Git Bash/WSL).

### First Time Setup

```bash
# Navigate to the app directory
cd weather-mcp-app

# Run setup (installs all dependencies)
./run.sh setup
```

### Configure API Keys

Before running, configure your API keys:

1. **Frontend API Key** - Edit `frontend/.env`:
   ```
   ANTHROPIC_API_KEY=your_anthropic_key_here
   ```

2. **Weather API Key** - Edit `mcp-server/.env`:
   ```
   OPENWEATHER_API_KEY=your_openweather_key_here
   ```

### Run the Application

```bash
# From the weather-mcp-app directory
./run.sh
```

The script will start three servers:
- **MCP Server** (Python) - Handles weather API calls
- **Express Proxy** (Node.js) - Bridges frontend and MCP server
- **Vite Dev Server** (React) - Frontend UI

Open your browser to: **http://localhost:5173**

Press `Ctrl+C` to stop all servers.

## Alternative: Manual Setup

If you prefer to run components separately:

### 1. Install Dependencies

```bash
# Install Python dependencies
cd mcp-server
pip3 install -r requirements.txt
cd ..

# Install Node.js dependencies
cd frontend
npm install
cd ..
```

### 2. Configure API Keys

Create/edit the `.env` files as shown above.

### 3. Run Components (in separate terminals)

**Terminal 1 - MCP Server:**
```bash
cd mcp-server
python3 main.py
```

**Terminal 2 - Express Proxy:**
```bash
cd frontend
node server.js
```

**Terminal 3 - Vite Dev Server:**
```bash
cd frontend
npm run dev
```

## Script Commands

The `run.sh` script supports multiple commands:

```bash
./run.sh setup          # Install all dependencies
./run.sh run            # Run the application (default)
./run.sh setup-and-run  # Install dependencies and run
./run.sh help           # Show help message
```

## Windows Users

If you're on Windows without Git Bash or WSL, you can run the commands manually:

```cmd
# Install Python dependencies
cd mcp-server
python -m pip install -r requirements.txt
cd ..

# Install Node.js dependencies
cd frontend
npm install
cd ..

# Then run the three components in separate Command Prompt windows as shown above
```

## Example Questions to Try

Once the app is running, try asking:

- "What is the weather in Mumbai right now?"
- "Give me a 5-day forecast for Bangalore"
- "What's the weather at coordinates 28.6139, 77.2090?"
- "Is it raining in Chennai today?"
- "Compare the weather in New York and London"

## Architecture

```
User → React Frontend → Anthropic Claude API
                              ↓ (tool_use)
                       Express Proxy (port 3001)
                              ↓
                       Python MCP Server
                              ↓
                       OpenWeatherMap API
```

## Troubleshooting

### Import Errors in Python
If you see import errors, the Python dependencies may not be installed for the correct Python version. Run the setup script:
```bash
./run.sh setup
```

Or manually install using the virtual environment (if using the script):
```bash
source .venv/bin/activate
pip install -r mcp-server/requirements.txt
```

### Externally Managed Python (macOS/Homebrew)
On newer macOS systems with Homebrew Python, you may see an "externally-managed-environment" error. The script automatically creates a virtual environment (`.venv/`) to work around this. If you need to run Python commands manually, activate the virtual environment first:
```bash
source .venv/bin/activate
```

### Port Already in Use
If ports 3001 or 5173 are already in use, you may need to:
- Stop other applications using those ports
- Or modify the port numbers in `frontend/server.js` and `frontend/vite.config.js`

### API Key Issues
- Make sure your API keys are correctly set in the `.env` files
- Check that there are no extra spaces or quotes around the keys
- Restart the servers after changing `.env` files

### Python Not Found
On some systems, you may need to use `python` instead of `python3`:
```bash
python main.py  # instead of python3 main.py
```

## Development

To modify the application:

- **Frontend**: React components in `frontend/src/`
- **MCP Server**: Python server in `mcp-server/main.py`
- **Proxy**: Express server in `frontend/server.js`

## License

MIT