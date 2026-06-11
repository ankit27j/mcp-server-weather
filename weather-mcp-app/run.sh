#!/bin/bash

# Cross-platform setup and run script for Weather MCP App
# Works on macOS, Linux, and Windows (Git Bash/WSL)

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}    Weather MCP App - Setup & Run      ${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""

# Function to print colored messages
print_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check prerequisites
print_info "Checking prerequisites..."

# Check Node.js
if command -v node &> /dev/null; then
    NODE_VERSION=$(node -v)
    print_success "Node.js found: $NODE_VERSION"
else
    print_error "Node.js not found. Please install Node.js 18+ from https://nodejs.org"
    exit 1
fi

# Check npm
if command -v npm &> /dev/null; then
    NPM_VERSION=$(npm -v)
    print_success "npm found: $NPM_VERSION"
else
    print_error "npm not found. Please install Node.js 18+ from https://nodejs.org"
    exit 1
fi

# Check Python
if command -v python3 &> /dev/null; then
    PYTHON_VERSION=$(python3 --version)
    print_success "Python found: $PYTHON_VERSION"
    PYTHON_CMD="python3"
elif command -v python &> /dev/null; then
    PYTHON_VERSION=$(python --version)
    print_success "Python found: $PYTHON_VERSION"
    PYTHON_CMD="python"
else
    print_error "Python not found. Please install Python 3.9+ from https://python.org"
    exit 1
fi

# Use the pip that corresponds to the detected Python version
# This ensures packages are installed for the correct Python
PIP_CMD="$PYTHON_CMD -m pip"
PIP_VERSION=$($PIP_CMD --version 2>/dev/null || echo "pip version unknown")
print_success "pip found: $PIP_VERSION"

# Check if we need to create a virtual environment
# (needed for externally-managed Python environments like on newer macOS)
VENV_DIR=".venv"
USE_VENV=false

# Test if we can install packages directly
if ! $PIP_CMD install --dry-run pip >/dev/null 2>&1; then
    print_info "System Python is externally managed. Creating virtual environment..."
    if [ ! -d "$VENV_DIR" ]; then
        $PYTHON_CMD -m venv $VENV_DIR
    fi
    source "$VENV_DIR/bin/activate"
    PIP_CMD="pip"
    PYTHON_CMD="python"
    USE_VENV=true
    print_success "Virtual environment created and activated"
fi

echo ""

# Setup function
setup() {
    print_info "Setting up the application..."
    
    # Install Python dependencies
    print_info "Installing Python dependencies..."
    if [ -f "mcp-server/requirements.txt" ]; then
        $PIP_CMD install -r mcp-server/requirements.txt
        print_success "Python dependencies installed"
    else
        print_warning "mcp-server/requirements.txt not found"
    fi
    
    # Install Node.js dependencies
    print_info "Installing Node.js dependencies for frontend..."
    if [ -f "frontend/package.json" ]; then
        cd frontend
        npm install
        cd ..
        print_success "Node.js dependencies installed"
    else
        print_warning "frontend/package.json not found"
    fi
    
    echo ""
    print_success "Setup complete!"
}

# Run function
run() {
    print_info "Starting the Weather MCP App..."
    echo ""
    
    # Check if .env files exist
    if [ ! -f "frontend/.env" ]; then
        print_warning "frontend/.env not found. Creating from template..."
        echo "# Add your Anthropic API key here" > frontend/.env
        echo "ANTHROPIC_API_KEY=your_key_here" >> frontend/.env
    fi
    
    if [ ! -f "mcp-server/.env" ]; then
        print_warning "mcp-server/.env not found. Creating from template..."
        echo "# Add your OpenWeatherMap API key here" > mcp-server/.env
        echo "OPENWEATHER_API_KEY=your_key_here" >> mcp-server/.env
    fi
    
    echo -e "${YELLOW}========================================${NC}"
    echo -e "${YELLOW}IMPORTANT: Make sure .env files are configured!${NC}"
    echo -e "${YELLOW}========================================${NC}"
    echo ""
    echo -e "${GREEN}Frontend .env:${NC} frontend/.env"
    echo -e "${GREEN}Server .env:${NC} mcp-server/.env"
    echo ""
    echo -e "${YELLOW}The app will start in 3 seconds. Press Ctrl+C to stop all servers.${NC}"
    echo ""
    sleep 3
    
    # Start MCP Server in background
    print_info "Starting MCP Server..."
    cd mcp-server
    $PYTHON_CMD main.py &
    MCP_PID=$!
    cd ..
    print_success "MCP Server started (PID: $MCP_PID)"
    
    # Wait a moment for server to initialize
    sleep 2
    
    # Start Express proxy server in background
    print_info "Starting Express proxy server..."
    cd frontend
    node server.js &
    PROXY_PID=$!
    cd ..
    print_success "Express proxy started (PID: $PROXY_PID)"
    
    # Wait a moment for proxy to initialize
    sleep 2
    
    # Start Vite dev server
    print_info "Starting Vite development server..."
    cd frontend
    npm run dev &
    VITE_PID=$!
    cd ..
    print_success "Vite dev server started (PID: $VITE_PID)"
    
    echo ""
    echo -e "${GREEN}========================================${NC}"
    echo -e "${GREEN}    Application is running!            ${NC}"
    echo -e "${GREEN}========================================${NC}"
    echo ""
    echo -e "${BLUE}Frontend URL:${NC} http://localhost:5173"
    echo -e "${BLUE}Proxy Server:${NC} http://localhost:3001"
    echo ""
    echo -e "${YELLOW}Press Ctrl+C to stop all servers${NC}"
    echo ""
    
    # Wait for any process to exit
    wait $MCP_PID $PROXY_PID $VITE_PID 2>/dev/null || true
    
    echo ""
    print_info "Application stopped"
}

# Parse command line arguments
case "${1:-run}" in
    setup)
        setup
        ;;
    run)
        run
        ;;
    setup-and-run|--full)
        setup
        run
        ;;
    help|--help|-h)
        echo "Weather MCP App - Cross-platform runner"
        echo ""
        echo "Usage: $0 [command]"
        echo ""
        echo "Commands:"
        echo "  setup          Install all dependencies"
        echo "  run            Run the application (default)"
        echo "  setup-and-run  Install dependencies and run"
        echo "  help           Show this help message"
        echo ""
        echo "Examples:"
        echo "  $0 setup       # First time setup"
        echo "  $0 run         # Run the app"
        echo "  $0             # Same as 'run'"
        ;;
    *)
        print_error "Unknown command: $1"
        echo "Use '$0 help' for usage information"
        exit 1
        ;;
esac