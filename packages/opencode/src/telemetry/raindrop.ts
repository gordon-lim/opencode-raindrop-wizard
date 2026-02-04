import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-node";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { trace } from "@opentelemetry/api";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

let sdk: NodeSDK | null = null;
let spanProcessor: BatchSpanProcessor | null = null;
let spanCount = 0;

/**
 * Get the log file path for Raindrop debugging
 */
function getLogFilePath(): string {
  const logDir = path.join(os.homedir(), ".opencode", "logs");
  try {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
  } catch (error) {
    // Fallback to temp directory
    return path.join(os.tmpdir(), "raindrop-debug.log");
  }
  return path.join(logDir, "raindrop-debug.log");
}

/**
 * Log a message to the debug file
 */
function logToFile(message: string): void {
  try {
    const logPath = getLogFilePath();
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}\n`;
    fs.appendFileSync(logPath, logMessage);
  } catch (error) {
    // Silently fail if logging fails
  }
}

/**
 * Initialize the log file with a separator
 */
function initLogFile(): void {
  try {
    const logPath = getLogFilePath();
    const separator = "\n" + "=".repeat(80) + "\n";
    const header = `NEW SESSION - ${new Date().toISOString()}\n`;
    fs.appendFileSync(logPath, separator + header + separator);
    console.log(`Raindrop debug logs will be written to: ${logPath}`);
  } catch (error) {
    // Silently fail
  }
}

/**
 * Load environment variables from .env file
 * Searches multiple locations to find the .env file
 */
function loadEnvFile(): void {
  logToFile("=== Starting .env file loading ===");
  logToFile(`Current working directory: ${process.cwd()}`);
  logToFile(`__dirname: ${__dirname}`);

  try {
    // Try multiple possible locations for the .env file
    const possiblePaths = [
      // Current working directory
      path.join(process.cwd(), ".env"),
      // Monorepo root (5 levels up from src/telemetry: ../../../../../../.env)
      path.resolve(__dirname, "../../../../../.env"),
      // Four levels up (packages/opencode/src/telemetry -> root)
      path.resolve(__dirname, "../../../../.env"),
      // Three levels up
      path.resolve(__dirname, "../../../.env"),
      // Two levels up
      path.resolve(__dirname, "../../.env"),
      // Same directory as this file
      path.resolve(__dirname, ".env"),
    ];

    logToFile(`Checking ${possiblePaths.length} possible .env file locations:`);
    possiblePaths.forEach((p, i) => {
      const exists = fs.existsSync(p);
      logToFile(`  [${i + 1}] ${p} - ${exists ? "EXISTS" : "NOT FOUND"}`);
    });

    let envContent: string | null = null;
    let foundPath: string | null = null;

    // Find the first .env file that exists
    for (const envPath of possiblePaths) {
      if (fs.existsSync(envPath)) {
        envContent = fs.readFileSync(envPath, "utf-8");
        foundPath = envPath;
        logToFile(`✓ Found .env file at: ${envPath}`);
        break;
      }
    }

    if (!envContent) {
      logToFile("✗ No .env file found in any location");
      return;
    }

    // Parse and load environment variables
    const lines = envContent.split("\n");
    let loadedCount = 0;
    let skippedCount = 0;

    logToFile(`Parsing .env file (${lines.length} lines)`);

    for (const line of lines) {
      const trimmed = line.trim();
      // Skip empty lines and comments
      if (!trimmed || trimmed.startsWith("#")) continue;

      // Parse KEY=VALUE format
      const match = trimmed.match(/^([^=]+)=(.*)$/);
      if (match) {
        const [, key, value] = match;
        const trimmedKey = key.trim();

        // Only set if not already in environment (don't override existing vars)
        if (!process.env[trimmedKey]) {
          // Remove quotes if present
          let trimmedValue = value.trim();
          if (
            (trimmedValue.startsWith('"') && trimmedValue.endsWith('"')) ||
            (trimmedValue.startsWith("'") && trimmedValue.endsWith("'"))
          ) {
            trimmedValue = trimmedValue.slice(1, -1);
          }
          process.env[trimmedKey] = trimmedValue;

          // Log loaded keys (mask the value for security)
          const maskedValue = trimmedValue.length > 0
            ? `${trimmedValue.substring(0, 4)}...${trimmedValue.substring(trimmedValue.length - 4)}`
            : "(empty)";
          logToFile(`  ✓ Loaded: ${trimmedKey} = ${maskedValue}`);
          loadedCount++;
        } else {
          logToFile(`  - Skipped: ${trimmedKey} (already in environment)`);
          skippedCount++;
        }
      }
    }

    logToFile(`Environment loading complete: ${loadedCount} loaded, ${skippedCount} skipped`);
  } catch (error) {
    logToFile(`✗ Error loading .env file: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Initialize the Raindrop OpenTelemetry SDK
 * Should be called once at application startup
 */
export function initializeRaindrop(): void {
  // Initialize log file
  initLogFile();
  logToFile("=== Raindrop Initialization Started ===");

  if (sdk) {
    logToFile("⚠ SDK already initialized, skipping");
    return;
  }

  // Load .env file before checking for RAINDROP_WRITE_KEY
  loadEnvFile();

  logToFile("\n=== Checking RAINDROP_WRITE_KEY ===");
  const raindropWriteKey = process.env.RAINDROP_WRITE_KEY;

  if (!raindropWriteKey) {
    logToFile("✗ RAINDROP_WRITE_KEY not found in environment");
    logToFile("Raindrop telemetry will NOT be enabled");
    logToFile("\nTo enable Raindrop telemetry:");
    logToFile("  1. Set RAINDROP_WRITE_KEY environment variable, OR");
    logToFile("  2. Add RAINDROP_WRITE_KEY=your-key to .env file in project root");
    console.log("Raindrop telemetry disabled (RAINDROP_WRITE_KEY not found)");
    return;
  }

  const maskedKey = `${raindropWriteKey.substring(0, 8)}...${raindropWriteKey.substring(raindropWriteKey.length - 4)}`;
  logToFile(`✓ RAINDROP_WRITE_KEY found: ${maskedKey}`);

  logToFile("\n=== Initializing OpenTelemetry SDK ===");
  logToFile("Configuration:");
  logToFile(`  - Service Name: opencode`);
  logToFile(`  - Exporter URL: https://api.raindrop.ai/v1/traces`);
  logToFile(`  - Span Processor: BatchSpanProcessor`);

  try {
    // Create a logging wrapper for the exporter
    class LoggingExporter extends OTLPTraceExporter {
      override async export(spans: ReadableSpan[], resultCallback: (result: any) => void): Promise<void> {
        logToFile(`📤 Exporting ${spans.length} span(s) to Raindrop API`);
        spans.forEach((span, i) => {
          logToFile(`  [${i + 1}] Span: ${span.name} (${span.spanContext().traceId})`);
        });

        // Call the original export
        return super.export(spans, (result) => {
          if (result.code === 0) {
            logToFile(`✓ Export successful (${spans.length} spans)`);
          } else {
            logToFile(`✗ Export failed: ${result.error || "Unknown error"}`);
          }
          resultCallback(result);
        });
      }
    }

    // Create the exporter with timeout settings
    const exporter = new LoggingExporter({
      url: "https://api.raindrop.ai/v1/traces",
      headers: {
        Authorization: `Bearer ${raindropWriteKey}`,
      }
    });

    // Create a logging wrapper for the span processor
    class LoggingBatchSpanProcessor extends BatchSpanProcessor {
      override onEnd(span: ReadableSpan): void {
        spanCount++;
        logToFile(`📝 Span ended [#${spanCount}]: ${span.name} (duration: ${span.duration[0]}s ${span.duration[1]}ns)`);
        super.onEnd(span);
      }
    }

    // Create span processor with more aggressive batching for faster export
    spanProcessor = new LoggingBatchSpanProcessor(exporter, {
      maxQueueSize: 100,
      maxExportBatchSize: 10,
      scheduledDelayMillis: 1000, // Export every 1 second
      exportTimeoutMillis: 10000,
    });

    sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: "opencode",
      }),
      spanProcessors: [spanProcessor],
    });

    logToFile("✓ NodeSDK instance created");
    logToFile("  - Batch export interval: 1000ms");
    logToFile("  - Max batch size: 10 spans");
    logToFile("  - Export timeout: 10000ms");

    sdk.start();
    logToFile("✓ SDK started successfully");

    // Verify the tracer provider is registered
    const tracer = trace.getTracer("opencode-verification");
    const tracerProvider = trace.getTracerProvider();
    logToFile(`✓ Tracer instance created: ${tracer !== undefined}`);
    logToFile(`✓ Tracer provider type: ${tracerProvider.constructor.name}`);

    // Create a test span to verify the setup works
    const testSpan = tracer.startSpan("test-raindrop-setup");
    testSpan.setAttribute("test", "initialization");
    testSpan.end();
    logToFile("✓ Test span created and ended successfully");

    const successMessage = "Raindrop telemetry enabled - traces will be sent to Raindrop API";
    console.log(successMessage);
    logToFile(`\n${successMessage}`);
    logToFile(`Debug logs: ${getLogFilePath()}`);

    // Setup shutdown handlers for multiple signals
    const shutdownHandler = async (signal: string) => {
      logToFile(`Received ${signal}, flushing and shutting down SDK`);
      try {
        // Force flush any pending spans
        if (spanProcessor) {
          logToFile("Forcing span processor flush...");
          await spanProcessor.forceFlush();
          logToFile("✓ Span processor flushed");
        }

        if (sdk) {
          logToFile("Shutting down SDK...");
          await sdk.shutdown();
          logToFile("✓ SDK shut down successfully");
          console.log("Raindrop SDK shut down successfully");
        }
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        logToFile(`✗ Error during shutdown: ${errorMsg}`);
        console.error("Error shutting down Raindrop SDK", error);
      }
    };

    // Register shutdown handlers
    process.on("SIGTERM", () => shutdownHandler("SIGTERM"));
    process.on("SIGINT", () => shutdownHandler("SIGINT"));
    process.on("beforeExit", () => {
      logToFile("Process beforeExit event, flushing spans");
      spanProcessor?.forceFlush().catch((err) => {
        logToFile(`Error flushing on exit: ${err}`);
      });
    });

    logToFile("=== Raindrop Initialization Complete ===\n");
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    logToFile(`✗ FATAL: Failed to initialize SDK: ${errorMsg}`);
    if (error instanceof Error && error.stack) {
      logToFile(`Stack trace:\n${error.stack}`);
    }
    console.error("Failed to initialize Raindrop SDK:", error);
  }
}

/**
 * Force flush any pending spans
 * Useful to ensure all traces are sent before the application exits
 */
export async function forceFlushRaindrop(): Promise<void> {
  if (spanProcessor) {
    logToFile("Manual force flush requested");
    try {
      await spanProcessor.forceFlush();
      logToFile("✓ Manual flush completed");
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logToFile(`✗ Error during manual flush: ${errorMsg}`);
      throw error;
    }
  }
}

/**
 * Shutdown the Raindrop SDK
 * Should be called before application exit
 */
export async function shutdownRaindrop(): Promise<void> {
  logToFile("Shutdown requested");
  try {
    // Force flush before shutting down
    if (spanProcessor) {
      logToFile("Flushing spans before shutdown...");
      await spanProcessor.forceFlush();
      logToFile("✓ Spans flushed");
    }

    if (sdk) {
      logToFile("Shutting down SDK...");
      await sdk.shutdown();
      logToFile("✓ SDK shut down");
      sdk = null;
      spanProcessor = null;
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    logToFile(`✗ Error during shutdown: ${errorMsg}`);
    throw error;
  }
}
