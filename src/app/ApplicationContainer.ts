import {
	ExitPolicyComparison,
	ExitPolicyRepository,
} from "../trading/ExitPolicyComparison";
import { AppConfig } from "../config/AppConfig";
import { TradingIdentity } from "../domain/TradingIdentity";
import { DryRunExecutor } from "../execution/DryRunExecutor";
import { LiveExecutor } from "../execution/LiveExecutor";
import { ExecutorRegistry } from "../execution/TradeExecutor";
import { PositionSizer } from "../features/sizing/PositionSizer";
import { SizingStatsCache } from "../features/sizing/SizingStatsCache";
import { BearerAuth } from "../http/auth/BearerAuth";
import { CandlesController } from "../http/controllers/CandlesController";
import { DashboardController } from "../http/controllers/DashboardController";
import { HomeController } from "../http/controllers/HomeController";
import { LogsController } from "../http/controllers/LogsController";
import { OrderController } from "../http/controllers/OrderController";
import { PerformanceController } from "../http/controllers/PerformanceController";
import { PredictProxyController } from "../http/controllers/PredictProxyController";
import { SignalsController } from "../http/controllers/SignalsController";
import { TradesController } from "../http/controllers/TradesController";
import { HttpServer } from "../http/HttpServer";
import { UtBotService } from "../indicators/ut-bot/UtBotService";
import { ApiCacheService } from "../infrastructure/cache/ApiCacheService";
import { AnalyticsRepository } from "../infrastructure/db/AnalyticsRepository";
import { DatabaseClient } from "../infrastructure/db/DatabaseClient";
import type {
	IAnalyticsRepository,
	ILogRepository,
	IOrderRepository,
	ISignalRepository,
} from "../infrastructure/db/interfaces";
import { LogRepository } from "../infrastructure/db/LogRepository";
import { OrderRepository } from "../infrastructure/db/OrderRepository";
import { SignalRepository } from "../infrastructure/db/SignalRepository";
import { AppLogger } from "../infrastructure/logging/AppLogger";
import { PredictApiClient } from "../infrastructure/predict/PredictApiClient";
import { PythonPredictionService } from "../infrastructure/python/PythonPredictionService";
import { MarketDataService } from "../market/MarketDataService";
import { ExitMonitorService } from "../trading/ExitMonitorService";
import { OrderService } from "../trading/OrderService";
import { SettlementService } from "../trading/SettlementService";
import { SignalGateService } from "../trading/SignalGateService";
import { WindowGuard } from "../trading/WindowGuard";

export class ApplicationContainer {
	readonly config: AppConfig;
	readonly db: DatabaseClient;
	readonly logRepo: ILogRepository;
	readonly orderRepo: IOrderRepository;
	readonly signalRepo: ISignalRepository;
	readonly analyticsRepo: IAnalyticsRepository;
	readonly apiCache: ApiCacheService;
	readonly logger: AppLogger;
	readonly predictApi: PredictApiClient;
	readonly marketData: MarketDataService;
	readonly utBot: UtBotService;
	readonly sizingCache: SizingStatsCache;
	readonly positionSizer: PositionSizer;
	readonly dryRunExecutor: DryRunExecutor;
	readonly liveExecutor: LiveExecutor;
	readonly executors: ExecutorRegistry;
	readonly windowGuard: WindowGuard;
	readonly signalGate: SignalGateService;
	readonly settlementService: SettlementService;
	readonly exitMonitorService: ExitMonitorService;
	readonly exitComparison: ExitPolicyComparison;
	readonly exitPolicyRepo: ExitPolicyRepository;
	readonly orderService: OrderService;
	readonly pythonPredictionService: PythonPredictionService;
	readonly httpServer: HttpServer;

	constructor(config = AppConfig.load()) {
		this.config = config;
		this.db = new DatabaseClient({
			url: config.databaseUrl,
			max: config.dbPoolMax,
			min: config.dbPoolMin,
			idleTimeoutSec: config.dbIdleTimeoutSec,
			connectTimeoutSec: config.dbConnectTimeoutSec,
			queueTimeoutSec: config.dbQueueTimeoutSec,
			queryTimeoutSec: config.dbQueryTimeoutSec,
			maxLifetimeSec: config.dbMaxLifetimeSec,
			onConnectionClose: (connId, err) => {
				if (err) {
					console.error(
						`[DB] Connection ${connId} closed unexpectedly:`,
						err.message,
					);
				}
			},
		});

		const logRepoImpl = new LogRepository(this.db);
		this.logRepo = logRepoImpl;
		this.orderRepo = new OrderRepository(this.db);
		this.signalRepo = new SignalRepository(this.db);
		this.analyticsRepo = new AnalyticsRepository(this.db);

		this.apiCache = new ApiCacheService(
			config,
			this.logRepo,
			this.signalRepo,
			this.orderRepo,
			this.analyticsRepo,
		);
		logRepoImpl.setOnPrune(() => this.apiCache.invalidateLogs());

		this.logger = new AppLogger(this.logRepo, config.dryRun);
		this.predictApi = new PredictApiClient(config, this.logger);
		this.marketData = new MarketDataService(
			config,
			this.predictApi,
			this.logger,
		);
		this.utBot = new UtBotService(config);

		this.sizingCache = new SizingStatsCache(this.analyticsRepo, this.logger);
		this.positionSizer = new PositionSizer(config, this.sizingCache);

		this.dryRunExecutor = new DryRunExecutor(
			config,
			this.marketData,
			this.logger,
		);
		this.liveExecutor = new LiveExecutor(
			config,
			this.predictApi,
			this.marketData,
			this.logger,
		);
		this.executors = new ExecutorRegistry(
			this.dryRunExecutor,
			this.liveExecutor,
		);

		this.windowGuard = new WindowGuard();
		this.signalGate = new SignalGateService(config, this.utBot, this.logger);
		this.settlementService = new SettlementService(
			this.orderRepo,
			this.signalRepo,
			this.predictApi,
			this.logger,
			this.apiCache,
		);
		this.exitMonitorService = new ExitMonitorService(
			config,
			this.utBot,
			this.executors,
			this.orderRepo,
			this.logger,
			this.apiCache,
		);
		const exitPolicyRepo = new ExitPolicyRepository(this.db);
		this.exitPolicyRepo = exitPolicyRepo;
		this.exitComparison = new ExitPolicyComparison(
			config,
			exitPolicyRepo,
			this.utBot,
			this.marketData,
			this.predictApi,
			this.logger,
		);
		this.orderService = new OrderService(
			config,
			this.windowGuard,
			this.signalGate,
			this.positionSizer,
			this.marketData,
			this.executors,
			this.utBot,
			this.orderRepo,
			this.signalRepo,
			this.settlementService,
			this.exitComparison,
			this.logger,
		);
		this.pythonPredictionService = new PythonPredictionService(
			config.pythonProjectPath,
			config.pythonExecutable,
			this.logger,
			(payload) => this.orderService.processPythonPrediction(payload),
		);

		const auth = new BearerAuth(config.apiToken);
		this.httpServer = new HttpServer(
			config,
			{
				home: new HomeController(this.logger),
				order: new OrderController(auth, this.orderService, this.logger),
				dashboard: new DashboardController(config, this.orderRepo, this.logger),
				trades: new TradesController(this.apiCache, this.logger),
				performance: new PerformanceController(
					this.analyticsRepo,
					this.logger,
					exitPolicyRepo,
				),
				signals: new SignalsController(this.apiCache),
				logs: new LogsController(this.apiCache),
				predictProxy: new PredictProxyController(this.predictApi, this.logger),
				candles: new CandlesController(
					this.orderRepo,
					this.signalRepo,
					this.logRepo,
					this.logger,
				),
			},
			this.logger,
		);
	}

	async start(): Promise<void> {
		this.logRepo.startPruneSchedule();
		const port = this.httpServer.start();

		// disable on reverhost
		await this.startTradingServices(false);

		this.logger.log("SERVER", `Running on http://localhost:${port}`);
		this.logger.log("SERVER", `Network:              ${this.config.network}`);
		this.logger.log(
			"SERVER",
			`Series:               ${this.config.seriesSlug}`,
		);
		this.logger.log(
			"SERVER",
			`DB pool:              max=${this.config.dbPoolMax} min=${this.config.dbPoolMin} idle=${this.config.dbIdleTimeoutSec}s connect=${this.config.dbConnectTimeoutSec}s query=${this.config.dbQueryTimeoutSec}s`,
		);
		this.logger.log(
			"SERVER",
			`Order amount min:     ${this.config.orderAmountMinUsdt} USDT`,
		);
		this.logger.log(
			"SERVER",
			`Order amount max:     ${this.config.orderAmountMaxUsdt} USDT`,
		);
		this.logger.log(
			"SERVER",
			`Confidence threshold: ${this.config.confidenceThreshold}`,
		);
		this.logger.log(
			"SERVER",
			`Auto approve:         ${this.config.autoApprove}`,
		);
		this.logger.log("SERVER", `Dry run:              ${this.config.dryRun}`);
		this.logger.log(
			"SERVER",
			`UT Bot gate:          ${this.config.utBotEnabled} (key=${this.config.utBotKeyValue} atr=${this.config.utBotAtrPeriod} maxAgeMin=${this.config.utBotMaxAgeMin} failOpen=${this.config.utBotFailOpen})`,
		);
		this.logger.log(
			"SERVER",
			`Exit monitor:         ${this.config.exitEnabled} (k=${this.config.exitK})`,
		);
	}

	async startWorker(): Promise<void> {
		this.pythonPredictionService.assertConfigured();
		this.logRepo.startPruneSchedule();
		await this.startTradingServices(true);
		this.logger.log(
			"WORKER",
			`Trading worker running without an HTTP listener (dryRun=${this.config.dryRun})`,
		);
	}

	private async startTradingServices(
		startPythonPrediction: boolean,
	): Promise<void> {
		const activeMode = TradingIdentity.modeFromDryRun(this.config.dryRun);
		await this.sizingCache.warmUp(activeMode);
		await this.exitComparison.start();
		this.logger.log(
			"EXIT_COMPARE",
			"New entries use expiry settlement and paper exit comparisons",
			{
				liveEntriesPaused: this.config.liveEntriesPaused,
			},
		);
		if (!this.config.executionDisabledReason) {
			await this.settlementService.resumePending();
			await this.exitMonitorService.resumePending(
				async (id, dryRun) =>
					dryRun &&
					(!this.exitComparison.ready ||
						(await this.exitPolicyRepo.hasTrial(id))),
			);
		} else {
			this.logger.warn(
				"EXECUTION",
				`${this.config.executionDisabledReason} Pending-order recovery is disabled.`,
			);
		}
		this.settlementService.startShadowSweeper();
		this.utBot.start();
		if (startPythonPrediction) this.pythonPredictionService.start();
	}

	async stop(): Promise<void> {
		this.exitComparison.stop();
		this.utBot.stop();
		await this.pythonPredictionService.stop();
		this.settlementService.stopShadowSweeper();
		this.logRepo.stopPruneSchedule();
		this.httpServer.stop();
		await this.db.close(5);
	}
}
