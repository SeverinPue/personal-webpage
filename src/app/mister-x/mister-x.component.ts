import { Component, OnInit, OnDestroy, AfterViewInit, ViewChild, ElementRef, NgZone } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import * as L from 'leaflet';
import * as QRCode from 'qrcode';
import { MisterXNetworkService } from './mister-x-network.service';

if (typeof window !== 'undefined') {
  (window as any).L = L;
  try {
    require('leaflet-rotate');
    // Fix leaflet-rotate (v0.2.8) + Leaflet 1.9.4 vector drift during mobile pinch-zoom & twist:
    // 1. Ensure Renderer container always keeps transform-origin: 0 0 (L.version string check fails on 1.9.4)
    // 2. Match GridLayer._setZoomTransform's exact world-pixel origin math so SVG/Canvas scales in lockstep with tiles
    // 3. Reproject vector paths (_reset) when 'rotate' fires mid-pinch so _zoom never desyncs from path coordinates
    const RProto: any = (L as any).Renderer?.prototype;
    if (RProto && !RProto.__mxZoomPatched) {
      RProto.__mxZoomPatched = true;
      const origOnAdd = RProto.onAdd;
      const origUpdate = RProto._update;
      const origGetEvents = RProto.getEvents;

      RProto.onAdd = function () {
        origOnAdd.apply(this, arguments);
        if (this._container) {
          this._container.classList.add('leaflet-zoom-animated');
          this._container.style.transformOrigin = '0 0';
        }
      };

      RProto._update = function () {
        origUpdate.apply(this, arguments);
        if (this._map && this._bounds) {
          this._origin = this._bounds.min.add(this._map.getPixelOrigin());
        }
      };

      RProto._onRotate = function () {
        if (!this._map || this._map._animatingZoom) return;
        this._reset();
      };

      RProto.getEvents = function () {
        const events = origGetEvents.apply(this, arguments);
        if (this._map && this._map._rotate) {
          events.rotate = this._onRotate;
        }
        return events;
      };

      RProto._updateTransform = function (center: L.LatLngExpression, zoom: number) {
        if (!this._map || !this._container || !this._bounds) return;
        const scale = this._map.getZoomScale(zoom, this._zoom);
        const origin = this._origin || this._bounds.min.add(this._map.getPixelOrigin());
        const offset = origin
          .multiplyBy(scale)
          .subtract((this._map as any)._getNewPixelOrigin(center, zoom))
          .round();
        L.DomUtil.setTransform(this._container, offset, scale);
      };
    }
  } catch (e) {}
}
import { MisterXAudioService } from './mister-x-audio.service';
import { BUILD_INFO } from '../../environments/build-info';
import {
  Player,
  Role,
  GameStatus,
  MapStyle,
  JokerType,
  JokerDrop,
  DetectiveGadgetType,
  DetectiveGadgetDrop,
  RadioMessageRecord,
  GameSettings,
  PingRecord,
  GameStatsSummary,
  GameEventMessage,
  TacticalTool,
  TacticalAnnotation,
  TacticalAnnotationType,
  TacticalEventMessage
} from './mister-x.types';

@Component({
  selector: 'app-mister-x',
  templateUrl: './mister-x.component.html',
  styleUrls: ['./mister-x.component.scss']
})
export class MisterXComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('mapContainer', { static: false }) mapContainer!: ElementRef;
  @ViewChild('lobbyMapContainer', { static: false }) lobbyMapContainer!: ElementRef;

  public readonly buildInfo = BUILD_INFO;

  // PWA Install Prompt
  private deferredInstallPrompt: any = null;
  public showPwaInstallBanner = false;
  public isIosInstallEligible = false;
  public showIosInstallHelp = false;
  public isStandaloneApp = false;
  private beforeInstallPromptHandler = (e: any) => {
    e.preventDefault();
    this.deferredInstallPrompt = e;
    if (!this.isStandaloneApp) {
      this.showPwaInstallBanner = true;
    }
  };
  private appInstalledHandler = () => {
    this.deferredInstallPrompt = null;
    this.showPwaInstallBanner = false;
    this.isStandaloneApp = true;
    this.showToast('App installiert! Du kannst Mister X jetzt vom Startbildschirm öffnen.');
  };

  // View state
  public viewState: 'JOIN_SCREEN' | 'LOBBY' | 'GAME' = 'JOIN_SCREEN';
  public gameStatus: GameStatus = 'LOBBY';

  // Current user info
  public playerName = '';
  public playerId = '';
  public isHost = false;
  public myRole: Role = 'UNASSIGNED';
  public myPlayer: Player | null = null;
  public roomCode = '';

  // Other players in room
  public players: Player[] = [];

  // Game Settings (configured by Host)
  public settings: GameSettings = {
    centerLat: 47.3769, // Default Zurich or user GPS
    centerLng: 8.5417,
    radiusMeters: 800,
    pingIntervalSeconds: 180, // 3 Minutes default
    catchRadiusMeters: 10,
    misterXPlayerId: '',
    gameDurationMinutes: 45,
    jokersEnabled: true,
    isTestLobby: false,
    shrinkingZoneEnabled: false,
    pingMode: 'EXACT',
    transitTicketsMax: 0,
    detectiveGadgetsEnabled: true
  };
  private radiusBroadcastDebounce: any = null;

  // Round timer, shrinking zone, transit & end-game stats/replay
  public gameStartTimestamp = 0;
  public gameEndsAtTimestamp = 0;
  public roundRemainingSeconds = 0;
  public roundElapsedSeconds = 0;
  public initialRadiusMeters = 800;
  private misterXTrailCoords: [number, number][] = [];
  public get misterXTrail(): [number, number][] {
    return this.gameStatsSummary?.misterXTrail && this.gameStatsSummary.misterXTrail.length >= 2
      ? this.gameStatsSummary.misterXTrail
      : this.misterXTrailCoords;
  }
  private misterXTotalDistanceMeters = 0;
  public jokersUsedCount = 0;
  public transitTicketsUsed = 0;
  public transitActiveUntil = 0;
  public transitRemainingSeconds = 0;
  public gameStatsSummary: GameStatsSummary | null = null;
  public viewingReplayMap = false;
  private replayPolylineHalo: L.Polyline | null = null;
  private replayPolylineCore: L.Polyline | null = null;

  // Ping tracking
  public pings: PingRecord[] = [];
  public lastPing: PingRecord | null = null;
  public nextPingInSeconds = 180;
  private pingTimerInterval: any = null;
  public nextPingTimestamp = 0;
  private pingSectorCircles: L.Circle[] = [];

  // Catch detection
  public distanceToMisterX: number | null = null;
  public canCatchMisterX = false;
  public misterXCaughtBy = '';
  public showCatchModal = false;
  public catchModalDismissed = false;
  public showRoleRevealModal = false;
  public mapBearing = 0;
  private wakeLockSentinel: any = null;

  // Real-life GPS
  public gpsActive = false;
  public gpsAccuracy: number | null = null;
  public isOutOfBounds = false;
  public currentLat: number | null = null;
  public currentLng: number | null = null;
  private watchPositionId: number | null = null;
  private lastPosBroadcastTime = 0;
  private locationHeartbeatInterval: any = null;

  // Simulator / Test Mode
  public centerManuallySet = false;
  public simulationMode = false;
  public showSimControls = false;

  // UI state
  public showQrModal = false;
  public showAbortModal = false;
  public qrCodeDataUrl = '';
  public copySuccess = false;
  public showPingHistory = false;
  public showPlayerListDrawer = false;
  public showMapStylePicker = false;
  public mapStyle: MapStyle = 'SWISSTOPO_COLOR';
  public soundMuted = false;
  public notificationText = '';
  private notificationTimer: any = null;
  public connectionError = '';
  public connecting = false;

  // Mister X Joker System (probability & density scale dynamically with zone radius)
  public readonly MAX_JOKER_INVENTORY = 3;
  public readonly JOKER_COLLECT_RADIUS_METERS = 28;
  public readonly JAMMER_DURATION_SECONDS = 45;
  public readonly DELAY_BONUS_SECONDS = 60;

  public jokerInventory: Record<JokerType, number> = {
    BLACKOUT: 0,
    DECOY: 0,
    JAMMER: 0,
    DELAY: 0
  };
  public jokerDrops: JokerDrop[] = [];
  private jokerDropMarkers = new Map<string, L.Marker>();
  private jokerRespawnTimers: any[] = [];
  public jokerDistanceProgress = 0;
  private lastJokerTrackLat: number | null = null;
  private lastJokerTrackLng: number | null = null;
  private lastInventoryFullToastTime = 0;

  public armedPingJoker: 'BLACKOUT' | 'DECOY' | null = null;
  public armedDecoyCoords: { lat: number; lng: number } | null = null;
  public pickingDecoyLocation = false;
  private armedDecoyMarker: L.Marker | null = null;
  public jokerDrawerOpen = false;
  private hostPendingPingOverride: { type: 'BLACKOUT' } | { type: 'DECOY'; lat: number; lng: number } | null = null;
  public jammerActiveUntil = 0;
  public jammerRemainingSeconds = 0;

  // Detective Quick-Radio & Live Comms (Detective-only over /tactics!)
  public readonly quickRadioPresets = [
    'Sichtkontakt!',
    'Prüfe Hotspot',
    'Gebiet abriegeln',
    'Brauche Verstärkung'
  ];
  public radioMessages: RadioMessageRecord[] = [];
  public latestRadioBanner: RadioMessageRecord | null = null;
  private radioBannerTimer: any = null;
  public showRadioPopover = false;

  // Detective Gadgets (Team-Drops on map, Detective-only over /tactics!)
  public readonly MAX_DETECTIVE_GADGETS = 2;
  public detectiveGadgetInventory: Record<DetectiveGadgetType, number> = {
    SCAN: 0,
    SPEED_PING: 0
  };
  public detectiveGadgetDrops: DetectiveGadgetDrop[] = [];
  private detectiveGadgetMarkers = new Map<string, L.Marker>();
  private detectiveGadgetRespawnTimer: any = null;
  public detectiveGadgetDrawerOpen = false;

  // Detective Tactical Drawing Board (Detective-only!)
  public tacticalBarOpen = false;
  public activeTacticalTool: TacticalTool = 'NONE';
  public tacticalAnnotations: TacticalAnnotation[] = [];
  private tacticalLayers = new Map<string, L.Layer[]>();
  private tacticalArrowUpdaters: Array<() => void> = [];
  private isDrawingTactical = false;
  private currentStrokePoints: [number, number][] = [];
  private previewHaloLine: L.Polyline | null = null;
  private previewCoreLine: L.Polyline | null = null;
  private previewArrowHead: L.Marker | null = null;
  private arrowPendingStart: [number, number] | null = null;
  private arrowPendingMarker: L.Marker | null = null;
  private zoneStartLatLng: L.LatLng | null = null;
  private currentZoneRadius = 75;
  private zoneDragged = false;
  private previewZoneHalo: L.Circle | null = null;
  private previewZoneCircle: L.Circle | null = null;

  // Leaflet maps & layers
  private gameMap: L.Map | null = null;
  private lobbyMap: L.Map | null = null;
  private gameTileLayer: L.TileLayer | null = null;
  private lobbyTileLayer: L.TileLayer | null = null;
  private boundaryHaloCircle: L.Circle | null = null;
  private boundaryCircle: L.Circle | null = null;
  private lobbyBoundaryHaloCircle: L.Circle | null = null;
  private lobbyBoundaryCircle: L.Circle | null = null;
  private lobbyCenterMarker: L.Marker | null = null;
  private playerMarkers = new Map<string, L.Marker>();
  private pingMarkers: L.Marker[] = [];
  private pingTrailPolyline: L.Polyline | null = null;

  // Subscriptions
  private subs: Subscription[] = [];

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private network: MisterXNetworkService,
    public audio: MisterXAudioService,
    private ngZone: NgZone
  ) {}

  ngOnInit(): void {
    // Generate or restore persistent Player ID
    let storedId = localStorage.getItem('mx_player_id');
    if (!storedId) {
      storedId = 'p_' + Math.random().toString(36).substring(2, 9);
      localStorage.setItem('mx_player_id', storedId);
    }
    this.playerId = storedId;

    // Restore Player Name
    const storedName = localStorage.getItem('mx_player_name');
    if (storedName) {
      this.playerName = storedName;
    }

    // Restore preferred swisstopo / map style
    const storedMapStyle = localStorage.getItem('mx_map_style') as MapStyle | null;
    if (
      storedMapStyle === 'SWISSTOPO_COLOR' ||
      storedMapStyle === 'SWISSTOPO_GREY' ||
      storedMapStyle === 'SWISSTOPO_AERIAL' ||
      storedMapStyle === 'OSM'
    ) {
      this.mapStyle = storedMapStyle;
    }

    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('online', this.handleOnline);

    // PWA standalone detection & install prompt listener
    if (typeof window !== 'undefined') {
      const standaloneMatch = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
      const iosStandalone = (navigator as any).standalone === true;
      this.isStandaloneApp = Boolean(standaloneMatch || iosStandalone);
      if (!this.isStandaloneApp) {
        const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
        if (isIos) {
          this.isIosInstallEligible = true;
          this.showPwaInstallBanner = true;
        }
        window.addEventListener('beforeinstallprompt', this.beforeInstallPromptHandler);
        window.addEventListener('appinstalled', this.appInstalledHandler);
      }
    }

    // Handle query params & session restoration
    this.subs.push(
      this.route.queryParams.subscribe(params => {
        const urlRoom = params['room'] ? params['room'].toUpperCase().trim() : '';

        // If we are currently connecting or already in LOBBY/GAME for this room, do NOT re-run!
        if (this.connecting || ((this.viewState === 'LOBBY' || this.viewState === 'GAME') && this.roomCode === urlRoom)) {
          return;
        }

        const savedSession = localStorage.getItem('mx_active_session');
        let sessionObj: any = null;
        if (savedSession) {
          try { sessionObj = JSON.parse(savedSession); } catch (e) {}
        }

        if (urlRoom) {
          // If entering via link or QR code with a room parameter:
          if (sessionObj && sessionObj.roomCode !== urlRoom) {
            localStorage.removeItem('mx_active_session');
            sessionObj = null;
          }

          // If the player was host in the saved session for this room, preserve host!
          const wasHost = (sessionObj && sessionObj.roomCode === urlRoom) ? !!sessionObj.isHost : false;

          this.roomCode = urlRoom;
          this.isHost = wasHost;

          // Ensure player has a name (fallback to generated agent name if empty)
          if (!this.playerName.trim()) {
            this.playerName = 'Agent ' + Math.floor(100 + Math.random() * 900);
            localStorage.setItem('mx_player_name', this.playerName);
          }

          // Directly join room into the lobby ONLY if on JOIN_SCREEN
          if (this.viewState === 'JOIN_SCREEN') {
            this.joinRoomInternal().then(() => {
              this.showToast(`Lobby ${this.roomCode} beigetreten!`);
              if (!this.isHost) {
                this.network.publishEvent({
                  type: 'REQUEST_SYNC',
                  senderId: this.playerId,
                  senderName: this.playerName,
                  timestamp: Date.now(),
                  payload: {}
                });
              }
            }).catch(err => {
              this.connecting = false;
              console.warn('Auto-join failed:', err);
            });
          }

        } else if (sessionObj && sessionObj.roomCode && sessionObj.playerName) {
          // No room in URL: restore session after lock screen or refresh
          this.roomCode = sessionObj.roomCode;
          this.playerName = sessionObj.playerName;
          this.playerId = sessionObj.playerId || this.playerId;
          this.isHost = !!sessionObj.isHost;

          if (this.viewState === 'JOIN_SCREEN') {
            this.joinRoomInternal().then(() => {
              this.showToast(`Sitzung für Raum ${this.roomCode} wiederhergestellt!`);
              if (!this.isHost) {
                this.network.publishEvent({
                  type: 'REQUEST_SYNC',
                  senderId: this.playerId,
                  senderName: this.playerName,
                  timestamp: Date.now(),
                  payload: {}
                });
              }
            }).catch(() => {
              this.connecting = false;
            });
          }
        }
      })
    );

    // Check initial GPS to center default coordinates
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.settings.centerLat = pos.coords.latitude;
          this.settings.centerLng = pos.coords.longitude;
          this.currentLat = pos.coords.latitude;
          this.currentLng = pos.coords.longitude;
          if (this.myPlayer) {
            this.myPlayer.lat = pos.coords.latitude;
            this.myPlayer.lng = pos.coords.longitude;
          }
          this.updateLobbyMapCenter();
        },
        (err) => console.log('Initial geolocation hint:', err.message),
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 }
      );
    }

    // Listen to network events
    this.subs.push(
      this.network.event$.subscribe(event => this.handleNetworkEvent(event)),
      this.network.location$.subscribe(loc => this.handleIncomingLocation(loc)),
      this.network.tactics$.subscribe(tactic => this.handleTacticalEvent(tactic)),
      this.network.connected$.subscribe(connected => {
        if (!connected && this.viewState !== 'JOIN_SCREEN') {
          console.warn('Network disconnected, attempting reconnection...');
        }
      })
    );
  }

  public async installPwa() {
    if (this.deferredInstallPrompt) {
      this.deferredInstallPrompt.prompt();
      try {
        const choice = await this.deferredInstallPrompt.userChoice;
        if (choice?.outcome === 'accepted') {
          this.showPwaInstallBanner = false;
        }
      } catch (e) {}
      this.deferredInstallPrompt = null;
    } else if (this.isIosInstallEligible) {
      this.showIosInstallHelp = !this.showIosInstallHelp;
    }
  }

  ngAfterViewInit(): void {
    // Initial map setup if needed
  }

  ngOnDestroy(): void {
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('beforeinstallprompt', this.beforeInstallPromptHandler);
    window.removeEventListener('appinstalled', this.appInstalledHandler);
    if (this.radiusBroadcastDebounce) clearTimeout(this.radiusBroadcastDebounce);
    if (this.radioBannerTimer) clearTimeout(this.radioBannerTimer);
    this.releaseWakeLock();
    this.stopGpsTracking();
    this.stopPingTimer();
    this.stopLocationHeartbeat();
    this.resetTacticalState();
    this.resetJokerState(false);
    this.resetRoundExtrasState();
    this.network.disconnect();
    this.subs.forEach(s => s.unsubscribe());
    if (this.gameMap) this.gameMap.remove();
    if (this.lobbyMap) this.lobbyMap.remove();
  }

  // --- LOBBY CREATION & JOINING ---

  public createLobby(isTestLobby = false) {
    if (!this.playerName.trim() || this.connecting) return;
    localStorage.setItem('mx_player_name', this.playerName.trim());

    // Generate clean 5-digit room code
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    this.roomCode = code;
    this.isHost = true;
    this.simulationMode = false;
    this.settings.isTestLobby = isTestLobby;
    this.joinRoomInternal();
  }

  public joinLobby() {
    if (!this.playerName.trim() || !this.roomCode.trim() || this.connecting) return;
    localStorage.setItem('mx_player_name', this.playerName.trim());
    this.roomCode = this.roomCode.toUpperCase().trim();
    this.isHost = false;
    this.simulationMode = false;
    this.settings.isTestLobby = false;
    this.joinRoomInternal();
  }

  private async joinRoomInternal() {
    if (this.connecting) return;
    this.connecting = true;
    this.connectionError = '';

    const isHostForThisRoom = this.isHost;

    this.myPlayer = {
      id: this.playerId,
      name: this.playerName.trim(),
      isHost: isHostForThisRoom,
      role: 'UNASSIGNED',
      lat: this.currentLat || this.settings.centerLat,
      lng: this.currentLng || this.settings.centerLng
    };

    // Update query params in URL without reloading
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { room: this.roomCode },
      queryParamsHandling: 'merge'
    });

    const timeoutTimer = setTimeout(() => {
      if (this.connecting) {
        this.connecting = false;
        this.connectionError = 'Verbindung hat zu lange gedauert. Bitte erneut versuchen.';
      }
    }, 8000);

    try {
      await this.network.connect(this.roomCode, this.myPlayer);
      clearTimeout(timeoutTimer);
      this.connecting = false;
      this.viewState = 'LOBBY';
      this.isHost = isHostForThisRoom;
      this.myPlayer.isHost = isHostForThisRoom;
      this.players = [this.myPlayer];
      this.startGpsTracking();
      this.generateQrCode();

      localStorage.setItem('mx_active_session', JSON.stringify({
        roomCode: this.roomCode,
        playerId: this.playerId,
        playerName: this.playerName,
        isHost: this.isHost
      }));

      // If joining existing room, request state sync
      if (!this.isHost) {
        setTimeout(() => {
          this.network.publishEvent({
            type: 'SYNC_STATE',
            senderId: this.playerId,
            senderName: this.playerName,
            timestamp: Date.now(),
            payload: { request: true }
          });
        }, 500);
      }

      // Initialize lobby preview map on next tick
      setTimeout(() => this.initLobbyMap(), 100);
    } catch (err: any) {
      clearTimeout(timeoutTimer);
      this.connecting = false;
      this.connectionError = 'Verbindung fehlgeschlagen: ' + (err.message || 'Server nicht erreichbar');
    }
  }

  public leaveLobby() {
    this.connecting = false;
    this.connectionError = '';
    localStorage.removeItem('mx_active_session');
    this.releaseWakeLock();
    this.stopGpsTracking();
    this.stopPingTimer();
    this.stopLocationHeartbeat();
    this.resetTacticalState();
    this.resetJokerState(true);
    this.resetRoundExtrasState();
    this.network.disconnect();
    this.viewState = 'JOIN_SCREEN';
    this.gameStatus = 'LOBBY';
    this.players = [];
    this.myRole = 'UNASSIGNED';
    this.pings = [];
    this.lastPing = null;
    this.roomCode = '';
    this.isHost = false;
    this.simulationMode = false;
    this.settings.isTestLobby = false;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { room: null },
      queryParamsHandling: 'merge'
    });
  }

  public getShareUrl(): string {
    const base = window.location.origin + window.location.pathname;
    return `${base}?room=${this.roomCode}`;
  }

  public copyShareLink() {
    const url = this.getShareUrl();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(() => {
        this.copySuccess = true;
        setTimeout(() => (this.copySuccess = false), 2500);
      });
    }
  }

  public shareInvite() {
    const url = this.getShareUrl();
    if (navigator.share) {
      navigator.share({
        title: 'Mister X Jagd!',
        text: `Komm in meine Reallife Mister X Runde (Code: ${this.roomCode})!`,
        url: url
      }).catch(() => {});
    } else {
      this.copyShareLink();
    }
  }

  public generateQrCode() {
    QRCode.toDataURL(
      this.getShareUrl(),
      { width: 260, margin: 2, color: { dark: '#000000', light: '#ffffff' } },
      (err, url) => {
        if (!err) {
          this.qrCodeDataUrl = url;
        }
      }
    );
  }

  // --- MAP LAYER SWITCHER (SWISSTOPO LANDESKARTE / GRAU / LUFTBILD / OSM) ---

  private createBaseTileLayer(style: MapStyle): L.TileLayer {
    switch (style) {
      case 'SWISSTOPO_GREY':
        return L.tileLayer(
          'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg',
          {
            maxNativeZoom: 19,
            maxZoom: 20,
            attribution: '© swisstopo'
          }
        );
      case 'SWISSTOPO_AERIAL':
        return L.tileLayer(
          'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
          {
            maxNativeZoom: 20,
            maxZoom: 20,
            attribution: '© swisstopo'
          }
        );
      case 'OSM':
        return L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxNativeZoom: 19,
          maxZoom: 20,
          attribution: '© OpenStreetMap'
        });
      case 'SWISSTOPO_COLOR':
      default:
        return L.tileLayer(
          'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg',
          {
            maxNativeZoom: 19,
            maxZoom: 20,
            attribution: '© swisstopo'
          }
        );
    }
  }

  public toggleMapStylePicker() {
    const next = !this.showMapStylePicker;
    this.closeAllDrawers();
    this.showMapStylePicker = next;
  }

  public setMapStyle(style: MapStyle) {
    this.mapStyle = style;
    this.showMapStylePicker = false;
    localStorage.setItem('mx_map_style', style);

    if (this.lobbyMap) {
      if (this.lobbyTileLayer) {
        this.lobbyTileLayer.remove();
      }
      this.lobbyTileLayer = this.createBaseTileLayer(style).addTo(this.lobbyMap);
      this.lobbyTileLayer.bringToBack();
    }

    if (this.gameMap) {
      if (this.gameTileLayer) {
        this.gameTileLayer.remove();
      }
      this.gameTileLayer = this.createBaseTileLayer(style).addTo(this.gameMap);
      this.gameTileLayer.bringToBack();
    }

    this.applyMapVectorContrast();
  }

  private applyMapVectorContrast() {
    const isAerial = this.mapStyle === 'SWISSTOPO_AERIAL';
    const strokeColor = isAerial ? '#ffffff' : '#09090b';
    const boundaryColor = isAerial ? '#38bdf8' : '#2563eb';
    const boundaryHaloColor = isAerial ? '#09090b' : '#ffffff';

    if (this.lobbyBoundaryHaloCircle) {
      this.lobbyBoundaryHaloCircle.setStyle({
        color: boundaryHaloColor
      });
    }
    if (this.lobbyBoundaryCircle) {
      this.lobbyBoundaryCircle.setStyle({
        color: boundaryColor,
        fillColor: boundaryColor,
        fillOpacity: isAerial ? 0.1 : 0.08
      });
    }
    if (this.boundaryHaloCircle) {
      this.boundaryHaloCircle.setStyle({
        color: boundaryHaloColor
      });
    }
    if (this.boundaryCircle) {
      this.boundaryCircle.setStyle({
        color: boundaryColor,
        fillColor: boundaryColor,
        fillOpacity: isAerial ? 0.08 : 0.06
      });
    }
    if (this.pingTrailPolyline) {
      this.pingTrailPolyline.setStyle({
        color: strokeColor
      });
    }
  }

  // --- HOST SETTINGS & LOBBY MAP ---

  private initLobbyMap() {
    if (!this.lobbyMapContainer || this.lobbyMap) return;

    this.lobbyMap = L.map(this.lobbyMapContainer.nativeElement, {
      center: [this.settings.centerLat, this.settings.centerLng],
      zoom: 14,
      maxZoom: 20,
      zoomControl: true
    });

    this.lobbyTileLayer = this.createBaseTileLayer(this.mapStyle).addTo(this.lobbyMap);

    const isAerial = this.mapStyle === 'SWISSTOPO_AERIAL';
    const boundaryColor = isAerial ? '#38bdf8' : '#2563eb';
    const boundaryHaloColor = isAerial ? '#09090b' : '#ffffff';

    this.lobbyBoundaryHaloCircle = L.circle([this.settings.centerLat, this.settings.centerLng], {
      radius: this.settings.radiusMeters,
      color: boundaryHaloColor,
      weight: 8,
      opacity: 0.9,
      fill: false,
      interactive: false
    }).addTo(this.lobbyMap);

    this.lobbyBoundaryCircle = L.circle([this.settings.centerLat, this.settings.centerLng], {
      radius: this.settings.radiusMeters,
      color: boundaryColor,
      fillColor: boundaryColor,
      fillOpacity: isAerial ? 0.1 : 0.08,
      weight: 4,
      dashArray: '10, 8',
      interactive: false
    }).addTo(this.lobbyMap);

    // Center pin icon (monochrome target bullseye)
    const centerIcon = L.divIcon({
      className: 'mx-center-marker',
      html: `<div class="mx-center-pin"><div class="mx-center-dot"></div></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    this.lobbyCenterMarker = L.marker([this.settings.centerLat, this.settings.centerLng], {
      icon: centerIcon,
      draggable: this.isHost
    }).addTo(this.lobbyMap);

    if (this.isHost) {
      this.lobbyCenterMarker.on('dragend', (e: any) => {
        const pos = e.target.getLatLng();
        this.settings.centerLat = pos.lat;
        this.settings.centerLng = pos.lng;
        this.centerManuallySet = true;
        this.updateLobbyMapCenter();
        this.broadcastSettings();
      });

      this.lobbyMap.on('click', (e: L.LeafletMouseEvent) => {
        this.settings.centerLat = e.latlng.lat;
        this.settings.centerLng = e.latlng.lng;
        this.centerManuallySet = true;
        this.updateLobbyMapCenter();
        this.broadcastSettings();
      });
    }

    setTimeout(() => this.lobbyMap?.invalidateSize(), 200);
  }

  public formatRadius(meters: number): string {
    if (!meters) return '0 m';
    if (meters >= 1000) {
      const km = meters / 1000;
      const formatted = meters % 1000 === 0 ? km.toFixed(1) : Number(km.toFixed(2)).toString();
      return `${formatted} km`;
    }
    return `${Math.round(meters)} m`;
  }

  public onRadiusSliderChange(rawVal: number | string) {
    if (!this.isHost) return;
    const val = Math.max(200, Math.min(5000, Math.round(Number(rawVal) / 50) * 50 || 800));
    this.settings.radiusMeters = val;
    if (this.lobbyBoundaryHaloCircle) {
      this.lobbyBoundaryHaloCircle.setRadius(val);
    }
    if (this.lobbyBoundaryCircle) {
      this.lobbyBoundaryCircle.setRadius(val);
    }
    if (this.radiusBroadcastDebounce) {
      clearTimeout(this.radiusBroadcastDebounce);
    }
    this.radiusBroadcastDebounce = setTimeout(() => {
      this.broadcastSettings();
      this.radiusBroadcastDebounce = null;
    }, 120);
  }

  public updateRadius(meters: number) {
    if (this.radiusBroadcastDebounce) {
      clearTimeout(this.radiusBroadcastDebounce);
      this.radiusBroadcastDebounce = null;
    }
    this.settings.radiusMeters = meters;
    if (this.lobbyBoundaryHaloCircle) {
      this.lobbyBoundaryHaloCircle.setRadius(meters);
    }
    if (this.lobbyBoundaryCircle) {
      this.lobbyBoundaryCircle.setRadius(meters);
    }
    this.broadcastSettings();
  }

  public updatePingInterval(seconds: number) {
    this.settings.pingIntervalSeconds = seconds;
    this.broadcastSettings();
  }

  public updateDuration(minutes: number) {
    if (!this.isHost) return;
    this.settings.gameDurationMinutes = minutes;
    this.broadcastSettings();
  }

  public setShrinkingZone(enabled: boolean) {
    if (!this.isHost) return;
    this.settings.shrinkingZoneEnabled = enabled;
    this.broadcastSettings();
  }

  public setPingMode(mode: 'EXACT' | 'SECTOR') {
    if (!this.isHost) return;
    this.settings.pingMode = mode;
    this.broadcastSettings();
  }

  public updateTransitTickets(maxTickets: number) {
    if (!this.isHost) return;
    this.settings.transitTicketsMax = maxTickets;
    this.broadcastSettings();
  }

  public setDetectiveGadgets(enabled: boolean) {
    if (!this.isHost) return;
    this.settings.detectiveGadgetsEnabled = enabled;
    this.broadcastSettings();
  }

  public setTestLobbyMode(isTest: boolean) {
    if (!this.isHost) return;
    this.settings.isTestLobby = isTest;
    if (!isTest) {
      this.simulationMode = false;
    }
    this.broadcastSettings();
  }

  public setCenterToMyGps() {
    if (this.currentLat && this.currentLng) {
      this.settings.centerLat = this.currentLat;
      this.settings.centerLng = this.currentLng;
      this.centerManuallySet = true;
      this.updateLobbyMapCenter();
      this.broadcastSettings();
      this.showToast('Zentrum auf deinen aktuellen GPS-Standort gesetzt!');
    } else {
      this.showToast('GPS-Standort wird noch ermittelt...');
    }
  }

  private updateLobbyMapCenter() {
    if (this.lobbyMap && this.lobbyBoundaryCircle && this.lobbyCenterMarker) {
      const latlng: L.LatLngTuple = [this.settings.centerLat, this.settings.centerLng];
      if (this.lobbyBoundaryHaloCircle) {
        this.lobbyBoundaryHaloCircle.setLatLng(latlng);
        this.lobbyBoundaryHaloCircle.setRadius(this.settings.radiusMeters);
      }
      this.lobbyBoundaryCircle.setLatLng(latlng);
      this.lobbyBoundaryCircle.setRadius(this.settings.radiusMeters);
      this.lobbyCenterMarker.setLatLng(latlng);
      this.lobbyMap.setView(latlng, this.lobbyMap.getZoom());
    }
  }

  public broadcastSettings() {
    if (!this.isHost) return;
    this.network.publishEvent({
      type: 'SETTINGS',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: { settings: this.settings }
    });
  }

  // --- START GAME & ROLE ASSIGNMENT ---

  public startGame() {
    if (!this.isHost) return;
    if (this.players.length < 1) {
      this.showToast('Mindestens 1 Spieler erforderlich');
      return;
    }

    // Role assignment:
    // If specific Mister X selected, use that, otherwise pick random player
    let misterXId = this.settings.misterXPlayerId;
    if (!misterXId || !this.players.some(p => p.id === misterXId)) {
      const randomIndex = Math.floor(Math.random() * this.players.length);
      misterXId = this.players[randomIndex].id;
    }

    const assignedPlayers = this.players.map(p => ({
      ...p,
      role: (p.id === misterXId ? 'MISTER_X' : 'DETECTIVE') as Role
    }));

    const now = Date.now();
    const startPingTs = now + this.settings.pingIntervalSeconds * 1000;

    this.network.publishEvent({
      type: 'START_GAME',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: now,
      payload: {
        settings: this.settings,
        players: assignedPlayers,
        startPingTimestamp: startPingTs,
        gameStartTimestamp: now,
        initialRadiusMeters: this.settings.radiusMeters
      }
    });

    this.applyGameStart(this.settings, assignedPlayers, startPingTs, true, now, this.settings.radiusMeters);
  }

  private applyGameStart(
    settings: GameSettings,
    assignedPlayers: Player[],
    nextPingTimestamp: number,
    isFreshStart = true,
    startTs?: number,
    initRadius?: number
  ) {
    this.settings = {
      jokersEnabled: true,
      shrinkingZoneEnabled: false,
      pingMode: 'EXACT',
      transitTicketsMax: 0,
      detectiveGadgetsEnabled: true,
      ...settings
    };
    this.players = assignedPlayers;
    this.gameStatus = 'PLAYING';
    this.viewState = 'GAME';

    const me = this.players.find(p => p.id === this.playerId);
    if (me) {
      this.myRole = me.role;
      this.myPlayer = me;
      this.network.updatePlayer(this.myPlayer);
    }

    // Reset previous round's tactical drawings, jokers & extras
    this.resetTacticalState();
    this.resetJokerState(isFreshStart);
    this.resetRoundExtrasState();

    this.gameStartTimestamp = startTs || Date.now();
    this.initialRadiusMeters = initRadius || this.settings.radiusMeters;
    this.gameEndsAtTimestamp =
      this.settings.gameDurationMinutes > 0
        ? this.gameStartTimestamp + this.settings.gameDurationMinutes * 60000
        : 0;

    if (!this.settings.isTestLobby) {
      this.simulationMode = false;
    }

    if (this.myRole === 'MISTER_X' && this.settings.jokersEnabled !== false) {
      if (isFreshStart || !this.restoreJokerState()) {
        this.spawnInitialJokerDrops();
        this.saveJokerState();
      } else if (this.jokerDrops.length < this.getJokerScaling().maxDrops) {
        this.scheduleJokerDropAttempt();
      }
    }

    const isDetective = this.myRole === 'DETECTIVE';
    this.network.setTacticsSubscription(isDetective);
    if (isDetective) {
      setTimeout(() => {
        this.network.publishTactical({
          action: 'REQUEST_SYNC',
          senderId: this.playerId,
          senderName: this.playerName,
          timestamp: Date.now()
        });
        if (this.settings.detectiveGadgetsEnabled !== false && this.isDetectiveLeader() && this.detectiveGadgetDrops.length === 0) {
          this.spawnInitialDetectiveGadgetDrops();
        }
      }, 500);
    }

    this.audio.playStartSound();
    this.audio.playRoleRevealSound(this.myRole === 'MISTER_X');
    this.showRoleRevealModal = true;
    if ('vibrate' in navigator) {
      navigator.vibrate([300, 150, 300, 150, 500]);
    }
    this.requestWakeLock();
    this.showToast(`Spiel gestartet — Rolle: ${this.myRole === 'MISTER_X' ? 'MISTER X' : 'DETEKTIV'}`);

    this.nextPingTimestamp = nextPingTimestamp;
    this.startPingTimer();

    // Start continuous location heartbeat & broadcast current position immediately
    this.startLocationHeartbeat();
    if (this.currentLat && this.currentLng && this.myPlayer) {
      this.network.publishLocation(this.currentLat, this.currentLng, this.gpsAccuracy || 10, this.myPlayer.heading);
    }

    setTimeout(() => {
      this.initGameMap();
    }, 200);
  }

  // --- IN-GAME MAP & RADAR ---

  private initGameMap() {
    if (!this.mapContainer) return;
    if (this.gameMap) {
      this.gameMap.remove();
      this.gameMap = null;
    }

    const L_LIB: any = (typeof window !== 'undefined' && (window as any).L && (window as any).L.Map?.prototype?.setBearing)
      ? (window as any).L
      : L;

    const center: L.LatLngTuple = [this.settings.centerLat, this.settings.centerLng];
    const map = L_LIB.map(this.mapContainer.nativeElement, {
      center: center,
      zoom: 15,
      maxZoom: 20,
      zoomControl: false,
      rotate: true,
      bearing: 0,
      touchRotate: true,
      rotateControl: false
    }) as L.Map;
    this.gameMap = map;

    // Prevent Leaflet's default touchZoom from fighting leaflet-rotate's unified 2-finger touchGestures
    if ((map as any).touchGestures && map.touchZoom) {
      map.touchZoom.disable();
      (map as any).touchGestures.enable();
      (map as any).touchGestures.zoom = true;
      (map as any).touchGestures.rotate = true;
    }

    this.mapBearing = 0;

    map.on('rotate' as any, () => {
      this.ngZone.run(() => {
        const b = typeof (map as any).getBearing === 'function' ? (map as any).getBearing() : 0;
        this.mapBearing = Math.round((b % 360 + 360) % 360);
        this.refreshTacticalArrowheads();
      });
    });

    map.on('zoom zoomend', () => {
      this.refreshTacticalArrowheads();
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (this.showMapStylePicker) {
        this.showMapStylePicker = false;
      }

      if (this.myRole === 'MISTER_X' && this.pickingDecoyLocation) {
        this.confirmDecoyLocation(e.latlng.lat, e.latlng.lng);
        return;
      }

      if (
        this.myRole === 'DETECTIVE' &&
        (this.activeTacticalTool === 'GOING' ||
          this.activeTacticalTool === 'PING' ||
          this.activeTacticalTool === 'SUSPECT' ||
          this.activeTacticalTool === 'SIGHTING' ||
          this.activeTacticalTool === 'BLOCK')
      ) {
        this.placeTacticalStamp(this.activeTacticalTool, e.latlng.lat, e.latlng.lng);
        return;
      }

      if (this.settings.isTestLobby && this.simulationMode && this.activeTacticalTool === 'NONE') {
        this.simulateMove(e.latlng.lat, e.latlng.lng);
      }
    });

    if (typeof (map as any).setBearing !== 'function') {
      this.initTouchRotation();
    }
    this.initTacticalDrawingEvents();

    // swisstopo / selectable map tiles
    this.gameTileLayer = this.createBaseTileLayer(this.mapStyle).addTo(map);

    const isAerial = this.mapStyle === 'SWISSTOPO_AERIAL';
    const strokeColor = isAerial ? '#ffffff' : '#09090b';
    const boundaryColor = isAerial ? '#38bdf8' : '#2563eb';
    const boundaryHaloColor = isAerial ? '#09090b' : '#ffffff';

    // Boundary zone outer contrast halo + Electric Blue ring
    this.boundaryHaloCircle = L.circle(center, {
      radius: this.settings.radiusMeters,
      color: boundaryHaloColor,
      weight: 8,
      opacity: 0.9,
      fill: false,
      interactive: false
    }).addTo(map);

    this.boundaryCircle = L.circle(center, {
      radius: this.settings.radiusMeters,
      color: boundaryColor,
      fillColor: boundaryColor,
      fillOpacity: isAerial ? 0.08 : 0.06,
      weight: 4,
      dashArray: '10, 8',
      interactive: false
    }).addTo(map);

    // Breadcrumb trail polyline for Mister X's past pings
    this.pingTrailPolyline = L.polyline([], {
      color: strokeColor,
      weight: 3,
      opacity: 0.85,
      dashArray: '6, 8',
      interactive: false
    }).addTo(map);

    // Clean up stale markers and render all current player markers immediately
    this.playerMarkers.forEach(m => m.remove());
    this.playerMarkers.clear();
    this.renderAllPlayerMarkers();

    // Restore any existing pings
    if (this.pings.length > 0) {
      this.pingMarkers.forEach(m => m.remove());
      this.pingMarkers = [];
      this.pings.forEach(p => this.addPingMarkerToMap(p));
    }

    // Restore any existing detective tactical annotations
    if (this.myRole === 'DETECTIVE' && this.tacticalAnnotations.length > 0) {
      this.tacticalLayers.clear();
      this.tacticalArrowUpdaters = [];
      this.tacticalAnnotations.forEach(a => this.renderTacticalAnnotation(a));
    }

    // Render Mister X collectible Joker drops & armed decoy marker
    if (this.myRole === 'MISTER_X' && this.settings.jokersEnabled !== false) {
      this.renderJokerDrops();
      if (this.armedPingJoker === 'DECOY' && this.armedDecoyCoords) {
        this.renderArmedDecoyMarker(this.armedDecoyCoords.lat, this.armedDecoyCoords.lng);
      }
    }

    // Render Detective gadget drops (Detective-only)
    if (this.myRole === 'DETECTIVE' && this.settings.detectiveGadgetsEnabled !== false) {
      this.renderDetectiveGadgetDrops();
    }

    // Trigger initial render
    setTimeout(() => {
      this.gameMap?.invalidateSize();
      this.centerOnMe();
      this.renderAllPlayerMarkers();
      this.refreshTacticalArrowheads();
    }, 300);
  }

  public centerOnMe() {
    if (!this.gameMap) return;
    if (this.currentLat && this.currentLng) {
      this.gameMap.setView([this.currentLat, this.currentLng], 16);
    } else {
      this.gameMap.setView([this.settings.centerLat, this.settings.centerLng], 15);
    }
  }

  public centerOnLastPing() {
    if (!this.gameMap || !this.lastPing) return;
    this.gameMap.setView([this.lastPing.lat, this.lastPing.lng], 16);
  }

  public fitGameZone() {
    if (!this.gameMap || !this.boundaryCircle) return;
    this.gameMap.fitBounds(this.boundaryCircle.getBounds(), { padding: [20, 20] });
  }

  // --- GPS GEOLOCATION ENGINE ---

  private startGpsTracking() {
    if (!('geolocation' in navigator)) {
      this.showToast('Geolocation wird von diesem Gerät nicht unterstützt!');
      return;
    }

    this.stopGpsTracking();

    const options: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: 1500,
      timeout: 10000
    };

    this.watchPositionId = navigator.geolocation.watchPosition(
      (pos) => {
        this.ngZone.run(() => {
          this.gpsActive = true;
          this.gpsAccuracy = Math.round(pos.coords.accuracy);
          this.currentLat = pos.coords.latitude;
          this.currentLng = pos.coords.longitude;

          if (this.viewState === 'LOBBY' && this.isHost && !this.centerManuallySet) {
            this.settings.centerLat = pos.coords.latitude;
            this.settings.centerLng = pos.coords.longitude;
            this.updateLobbyMapCenter();
            this.broadcastSettings();
          }

          this.onPositionUpdate(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, pos.coords.heading || 0);
        });
      },
      (err) => {
        this.ngZone.run(() => {
          console.warn('GPS Watch error:', err.message);
        });
      },
      options
    );
  }

  private stopGpsTracking() {
    if (this.watchPositionId !== null) {
      navigator.geolocation.clearWatch(this.watchPositionId);
      this.watchPositionId = null;
    }
  }

  private startLocationHeartbeat() {
    this.stopLocationHeartbeat();
    this.locationHeartbeatInterval = setInterval(() => {
      if (this.currentLat && this.currentLng && this.myPlayer && this.network.isConnected()) {
        this.network.publishLocation(
          this.currentLat,
          this.currentLng,
          this.gpsAccuracy || 10,
          this.myPlayer.heading
        );
      }
    }, 3000);
  }

  private stopLocationHeartbeat() {
    if (this.locationHeartbeatInterval) {
      clearInterval(this.locationHeartbeatInterval);
      this.locationHeartbeatInterval = null;
    }
  }

  private onPositionUpdate(lat: number, lng: number, accuracy?: number, heading?: number) {
    if (!this.myPlayer) return;

    this.myPlayer.lat = lat;
    this.myPlayer.lng = lng;
    this.myPlayer.accuracy = accuracy;
    this.myPlayer.heading = heading;

    // Check boundary with hysteresis / buffer to prevent false alarms near border or during GPS drift
    const distFromCenter = this.calculateDistance(lat, lng, this.settings.centerLat, this.settings.centerLng);
    const buffer = Math.max(25, Math.min(accuracy || 10, 50));

    if (!this.isOutOfBounds) {
      if (distFromCenter > (this.settings.radiusMeters + buffer)) {
        this.isOutOfBounds = true;
      }
    } else {
      if (distFromCenter <= (this.settings.radiusMeters + 10)) {
        this.isOutOfBounds = false;
      }
    }
    this.myPlayer.isOutOfBounds = this.isOutOfBounds;

    // Throttle location broadcasts to MQTT (every 2.5 seconds)
    const now = Date.now();
    if (now - this.lastPosBroadcastTime > 2500) {
      this.lastPosBroadcastTime = now;
      this.network.publishLocation(lat, lng, accuracy, heading);
    }

    // Update map marker for self
    this.updatePlayerMapMarker(this.myPlayer);

    // If game is active, check catch conditions, trail tracking, Joker drops & Detective gadgets
    if (this.gameStatus === 'PLAYING') {
      if (this.myRole === 'MISTER_X') {
        this.recordMisterXTrailPoint(lat, lng);
        if (this.settings.jokersEnabled !== false) {
          this.evaluateJokerCollection(lat, lng, accuracy);
        }
      } else if (this.myRole === 'DETECTIVE' && this.settings.detectiveGadgetsEnabled !== false) {
        this.evaluateDetectiveGadgetCollection(lat, lng, accuracy);
      }
      this.evaluateCatchRadius();
    }
  }

  // --- PING SYSTEM (Every X minutes, default 3 min) ---

  private startPingTimer() {
    this.stopPingTimer();

    this.updatePingCountdown();
    this.pingTimerInterval = setInterval(() => {
      this.updatePingCountdown();
    }, 1000);
  }

  private stopPingTimer() {
    if (this.pingTimerInterval) {
      clearInterval(this.pingTimerInterval);
      this.pingTimerInterval = null;
    }
  }

  private updatePingCountdown() {
    const now = Date.now();
    const diff = Math.max(0, Math.floor((this.nextPingTimestamp - now) / 1000));
    this.nextPingInSeconds = diff;

    // Update round duration / remaining countdown & transit timer
    if (this.gameStartTimestamp > 0) {
      this.roundElapsedSeconds = Math.max(0, Math.floor((now - this.gameStartTimestamp) / 1000));
    }
    if (this.gameEndsAtTimestamp > 0) {
      this.roundRemainingSeconds = Math.max(0, Math.floor((this.gameEndsAtTimestamp - now) / 1000));
      if (this.roundRemainingSeconds === 0 && this.isHost && this.gameStatus === 'PLAYING') {
        this.triggerMisterXEscapeWin();
        return;
      }
    } else {
      this.roundRemainingSeconds = 0;
    }

    this.transitRemainingSeconds =
      this.transitActiveUntil > now ? Math.ceil((this.transitActiveUntil - now) / 1000) : 0;

    // Also tick Jammer countdown if active
    this.updateJammerCountdown();

    // Sound alert at 5, 4, 3, 2, 1 seconds
    if (diff <= 5 && diff > 0) {
      this.audio.playTickSound();
    }

    // If Host and time expired, trigger Ping
    if (diff === 0 && this.isHost) {
      this.triggerMisterXPing();
    }
  }

  public triggerMisterXPing() {
    // Check Shrinking Zone (active from Ping #3 onwards if enabled)
    let shrunkRadius: number | undefined;
    if (this.settings.shrinkingZoneEnabled && this.pings.length >= 2) {
      const minRadius = Math.max(150, Math.round(this.initialRadiusMeters * 0.35));
      const stepShrink = Math.max(40, Math.round(this.initialRadiusMeters * 0.12));
      const nextRadius = Math.max(minRadius, this.settings.radiusMeters - stepShrink);
      if (nextRadius < this.settings.radiusMeters) {
        this.settings.radiusMeters = nextRadius;
        shrunkRadius = nextRadius;
      }
    }

    if (this.hostPendingPingOverride?.type === 'BLACKOUT') {
      this.hostPendingPingOverride = null;
      this.broadcastPingRecord(0, 0, undefined, true, shrunkRadius);
      return;
    }

    if (this.hostPendingPingOverride?.type === 'DECOY') {
      const decoy = this.hostPendingPingOverride;
      this.hostPendingPingOverride = null;
      this.broadcastPingRecord(decoy.lat, decoy.lng, 12, false, shrunkRadius);
      return;
    }

    const misterX = this.players.find(p => p.role === 'MISTER_X');
    if (!misterX || misterX.lat === undefined || misterX.lng === undefined) {
      // Mister X coords not yet received or solo test
      const pingLat = misterX?.lat || this.currentLat || this.settings.centerLat;
      const pingLng = misterX?.lng || this.currentLng || this.settings.centerLng;
      this.broadcastPingRecord(pingLat, pingLng, undefined, false, shrunkRadius);
    } else {
      this.broadcastPingRecord(misterX.lat, misterX.lng, misterX.accuracy, false, shrunkRadius);
    }
  }

  private broadcastPingRecord(
    lat: number,
    lng: number,
    accuracy?: number,
    suppressed = false,
    shrunkRadius?: number
  ) {
    const pingNumber = this.pings.length + 1;
    const nextTimestamp = Date.now() + this.settings.pingIntervalSeconds * 1000;

    let finalLat = lat;
    let finalLng = lng;
    let sectorRadiusMeters: number | undefined;

    // Sector Ping Mode: every 2nd ping (even pingNumber) uses an approximate offset sector circle
    if (!suppressed && this.settings.pingMode === 'SECTOR' && pingNumber % 2 === 0) {
      sectorRadiusMeters = Math.max(90, Math.min(240, Math.round(this.settings.radiusMeters * 0.22)));
      const offsetDist = sectorRadiusMeters * (0.2 + Math.random() * 0.5);
      const offsetAngle = Math.random() * Math.PI * 2;
      const shifted = this.offsetLatLng(lat, lng, offsetDist, offsetAngle);
      finalLat = shifted.lat;
      finalLng = shifted.lng;
    }

    const record: PingRecord = {
      pingNumber,
      timestamp: Date.now(),
      lat: finalLat,
      lng: finalLng,
      accuracy,
      suppressed,
      sectorRadiusMeters,
      zoneRadiusMeters: shrunkRadius
    };

    this.network.publishEvent({
      type: 'PING',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        record,
        nextPingTimestamp: nextTimestamp
      }
    });

    this.applyNewPing(record, nextTimestamp);
  }

  private applyNewPing(record: PingRecord, nextTimestamp: number) {
    if (this.pings.some(p => p.pingNumber === record.pingNumber || Math.abs(p.timestamp - record.timestamp) < 2000)) {
      return;
    }
    this.pings.push(record);
    this.nextPingTimestamp = nextTimestamp;

    if (record.zoneRadiusMeters) {
      this.applyZoneShrink(record.zoneRadiusMeters);
    }

    if (record.suppressed) {
      if (this.myRole === 'MISTER_X' && this.armedPingJoker === 'BLACKOUT') {
        this.armedPingJoker = null;
        this.saveJokerState();
      }
      this.audio.playJokerActivateSound();
      this.showToast(
        this.myRole === 'MISTER_X'
          ? `Blackout erfolgreich — Ortung #${record.pingNumber} blockiert!`
          : `BLACKOUT! Ping #${record.pingNumber} wurde von Mister X blockiert!`
      );
      return;
    }

    this.lastPing = record;

    // Audio & vibration alert!
    this.audio.playPingSound();

    if (this.myRole === 'MISTER_X' && this.armedPingJoker === 'DECOY') {
      this.armedPingJoker = null;
      this.armedDecoyCoords = null;
      this.removeArmedDecoyMarker();
      this.saveJokerState();
      this.showToast(`Phantom-Ping #${record.pingNumber} ausgespielt — Detektive getäuscht!`);
    } else if (record.sectorRadiusMeters) {
      this.showToast(`SEKTOR-PING #${record.pingNumber} — Suchbereich ~${record.sectorRadiusMeters}m markiert`);
    } else {
      this.showToast(`PING #${record.pingNumber} — Mister X geortet`);
    }

    // Add marker on Leaflet map
    this.addPingMarkerToMap(record);

    // Update distance calculation
    if (this.currentLat && this.currentLng) {
      this.distanceToMisterX = Math.round(this.calculateDistance(this.currentLat, this.currentLng, record.lat, record.lng));
    }
  }

  private addPingMarkerToMap(record: PingRecord) {
    if (!this.gameMap || record.suppressed) return;

    if (record.sectorRadiusMeters && record.sectorRadiusMeters > 0) {
      const sectorCircle = L.circle([record.lat, record.lng], {
        radius: record.sectorRadiusMeters,
        color: '#f59e0b',
        fillColor: '#f59e0b',
        fillOpacity: 0.14,
        weight: 2.5,
        dashArray: '6, 6',
        interactive: false
      }).addTo(this.gameMap);
      this.pingSectorCircles.push(sectorCircle);
    }

    const labelText = record.sectorRadiusMeters ? `#${record.pingNumber}~` : `#${record.pingNumber}`;
    const pingHtml = `
      <div class="sonar-ping-marker ${record.sectorRadiusMeters ? 'is-sector' : ''}">
        <div class="sonar-ring"></div>
        <div class="sonar-ring-delay"></div>
        <div class="sonar-core">${labelText}</div>
      </div>
    `;

    const icon = L.divIcon({
      className: 'mx-ping-div-icon',
      html: pingHtml,
      iconSize: [44, 44],
      iconAnchor: [22, 22]
    });

    const popupSub = record.sectorRadiusMeters
      ? `Sektor-Ortung (~${record.sectorRadiusMeters} m Umkreis)`
      : 'Exakte Ortung';

    const marker = L.marker([record.lat, record.lng], { icon })
      .addTo(this.gameMap)
      .bindPopup(`<strong>PING #${record.pingNumber}</strong><br>${popupSub}<br>${new Date(record.timestamp).toLocaleTimeString()}`);

    this.pingMarkers.push(marker);

    // Update polyline trail (skip suppressed Blackout entries)
    if (this.pingTrailPolyline) {
      const latlngs = this.pings
        .filter(p => !p.suppressed)
        .map(p => [p.lat, p.lng] as L.LatLngTuple);
      this.pingTrailPolyline.setLatLngs(latlngs);
    }
  }

  // --- CATCH & ESCAPE LOGIC ---

  private evaluateCatchRadius() {
    const misterX = this.players.find(p => p.role === 'MISTER_X');
    if (!misterX || misterX.lat === undefined || misterX.lng === undefined || !this.currentLat || !this.currentLng) {
      this.canCatchMisterX = false;
      this.showCatchModal = false;
      return;
    }

    const dist = this.calculateDistance(this.currentLat, this.currentLng, misterX.lat, misterX.lng);
    this.distanceToMisterX = Math.round(dist);

    if (this.myRole === 'DETECTIVE' && this.gameStatus === 'PLAYING') {
      const withinRange = dist <= (this.settings.catchRadiusMeters || 10);
      this.canCatchMisterX = withinRange;

      if (withinRange) {
        if (!this.showCatchModal && !this.catchModalDismissed) {
          this.showCatchModal = true;
          this.audio.playCatchAlertSound();
          if ('vibrate' in navigator) {
            navigator.vibrate([200, 100, 200, 100, 400]);
          }
        }
      } else {
        this.catchModalDismissed = false;
        this.showCatchModal = false;
      }
    }
  }

  public dismissCatchModal() {
    this.showCatchModal = false;
    this.catchModalDismissed = true;
    this.showToast('Popup minimiert — Zugriff-Button bleibt aktiv');
  }

  public openCatchModal() {
    if (this.canCatchMisterX) {
      this.showCatchModal = true;
    }
  }

  public catchMisterX() {
    const maxRadius = this.settings.catchRadiusMeters || 10;
    if (!this.canCatchMisterX && this.distanceToMisterX !== null && this.distanceToMisterX > maxRadius) {
      this.showToast(`Distanz zu gross (${this.distanceToMisterX}m) — Maximal ${maxRadius}m erforderlich`);
      return;
    }

    this.showCatchModal = false;
    this.catchModalDismissed = false;
    const stats = this.buildGameStatsSummary();

    this.network.publishEvent({
      type: 'CATCH',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        catcherName: this.playerName,
        catcherId: this.playerId,
        stats
      }
    });

    this.applyCatch(this.playerName, stats);
  }

  private applyCatch(catcherName: string, incomingStats?: GameStatsSummary) {
    this.gameStatus = 'CAUGHT';
    this.misterXCaughtBy = catcherName;
    this.showCatchModal = false;
    this.catchModalDismissed = false;
    this.gameStatsSummary = this.mergeGameStats(incomingStats);
    this.audio.playCatchSound();
    this.stopPingTimer();
    this.resetJokerState(true);
    this.showToast(`ZUGRIFF ERFOLGREICH — Mister X gestellt von ${catcherName}`);
  }

  private triggerMisterXEscapeWin() {
    if (!this.isHost || this.gameStatus !== 'PLAYING') return;
    const stats = this.buildGameStatsSummary();
    this.network.publishEvent({
      type: 'END_GAME',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        outcome: 'ESCAPED',
        stats
      }
    });
    this.applyEscapeVictory(stats);
  }

  private applyEscapeVictory(incomingStats?: GameStatsSummary) {
    this.gameStatus = 'ESCAPED';
    this.showCatchModal = false;
    this.catchModalDismissed = false;
    this.gameStatsSummary = this.mergeGameStats(incomingStats);
    this.audio.playRoleRevealSound(true);
    this.stopPingTimer();
    this.resetJokerState(true);
    this.showToast('ZEIT ABGELAUFEN — Mister X ist erfolgreich entkommen!');
  }

  public openAbortModal() {
    if (!this.isHost) return;
    this.closeAllDrawers();
    this.showAbortModal = true;
  }

  public closeAbortModal() {
    this.showAbortModal = false;
  }

  public confirmAbortToLobby() {
    if (!this.isHost) return;
    this.showAbortModal = false;
    this.restartGame(true);
    this.showToast('Spiel abgebrochen — Alle Spieler zurück in der Lobby.');
  }

  public abortAndCloseLobby() {
    if (!this.isHost) return;
    this.showAbortModal = false;
    this.network.publishEvent({
      type: 'END_GAME',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: { closeLobby: true }
    });
    setTimeout(() => {
      this.leaveLobby();
      this.showToast('Spiel & Lobby wurden für alle beendet.');
    }, 120);
  }

  public restartGame(aborted = false) {
    if (!this.isHost) return;
    this.showAbortModal = false;
    this.showRoleRevealModal = false;
    this.gameStatus = 'LOBBY';
    this.viewState = 'LOBBY';
    this.pings = [];
    this.lastPing = null;
    this.canCatchMisterX = false;
    this.misterXCaughtBy = '';
    this.showCatchModal = false;
    this.catchModalDismissed = false;
    if (this.initialRadiusMeters > 0) {
      this.settings.radiusMeters = this.initialRadiusMeters;
    }
    this.releaseWakeLock();
    this.stopPingTimer();
    this.stopLocationHeartbeat();
    this.resetTacticalState();
    this.resetJokerState(true);
    this.resetRoundExtrasState();
    this.network.setTacticsSubscription(false);

    // Clear map markers
    this.pingMarkers.forEach(m => m.remove());
    this.pingMarkers = [];
    this.pingSectorCircles.forEach(c => c.remove());
    this.pingSectorCircles = [];
    if (this.pingTrailPolyline) {
      this.pingTrailPolyline.setLatLngs([]);
    }
    this.playerMarkers.forEach(m => m.remove());
    this.playerMarkers.clear();

    this.network.publishEvent({
      type: 'END_GAME',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: { restartToLobby: true, aborted, restoredRadiusMeters: this.settings.radiusMeters }
    });

    setTimeout(() => {
      this.initLobbyMap();
    }, 200);
  }

  // --- NETWORK EVENT HANDLING ---

  private handleNetworkEvent(msg: GameEventMessage) {
    // Ignore self messages for some actions
    switch (msg.type) {
      case 'JOIN': {
        const joinedPlayer: Player = msg.payload.player;
        if (joinedPlayer.id !== this.playerId) {
          const idx = this.players.findIndex(p => p.id === joinedPlayer.id);
          if (idx >= 0) {
            this.players[idx] = { ...this.players[idx], ...joinedPlayer };
          } else {
            this.players.push(joinedPlayer);
            this.showToast(`${joinedPlayer.name} ist beigetreten!`);
          }

          // If Host, respond with current state & settings
          if (this.isHost) {
            this.publishSyncState();
          }
        }
        break;
      }

      case 'LEAVE': {
        const leavingId = msg.senderId;
        const p = this.players.find(x => x.id === leavingId);
        if (p) {
          this.showToast(`${p.name} hat die Lobby verlassen.`);
        }
        this.players = this.players.filter(x => x.id !== leavingId);

        // Remove marker
        const marker = this.playerMarkers.get(leavingId);
        if (marker) {
          marker.remove();
          this.playerMarkers.delete(leavingId);
        }

        // If host left, elect oldest player
        if (p?.isHost && this.players.length > 0) {
          if (this.players[0].id === this.playerId) {
            this.isHost = true;
            this.myPlayer!.isHost = true;
            this.network.updatePlayer(this.myPlayer!);
            this.showToast('Du bist jetzt der neue Host!');
          }
        }
        break;
      }

      case 'SETTINGS': {
        if (!this.isHost && msg.payload.settings) {
          this.settings = {
            jokersEnabled: true,
            shrinkingZoneEnabled: false,
            pingMode: 'EXACT',
            transitTicketsMax: 0,
            detectiveGadgetsEnabled: true,
            ...msg.payload.settings
          };
          this.updateLobbyMapCenter();
        }
        break;
      }

      case 'REQUEST_SYNC': {
        if (this.isHost) {
          this.publishSyncState();
        }
        break;
      }

      case 'SYNC_STATE': {
        if (!this.isHost && msg.payload.settings) {
          this.settings = {
            jokersEnabled: true,
            shrinkingZoneEnabled: false,
            pingMode: 'EXACT',
            transitTicketsMax: 0,
            detectiveGadgetsEnabled: true,
            ...msg.payload.settings
          };
          this.players = msg.payload.players || this.players;

          // If current player is marked as host in the received player list, update isHost
          const meInList = this.players.find(p => p.id === this.playerId);
          if (meInList && meInList.isHost) {
            this.isHost = true;
          }

          // If game is in progress
          if (msg.payload.gameStatus === 'PLAYING') {
            this.applyGameStart(
              msg.payload.settings,
              msg.payload.players,
              msg.payload.nextPingTimestamp,
              false,
              msg.payload.gameStartTimestamp,
              msg.payload.initialRadiusMeters
            );
            if (msg.payload.pings) {
              msg.payload.pings.forEach((p: PingRecord) => this.applyNewPing(p, msg.payload.nextPingTimestamp));
            }
            if (msg.payload.jammerActiveUntil && msg.payload.jammerActiveUntil > Date.now()) {
              this.applyJammer(msg.payload.jammerActiveUntil, true);
            }
            if (typeof msg.payload.transitTicketsUsed === 'number') {
              this.transitTicketsUsed = msg.payload.transitTicketsUsed;
            }
          }
        }
        break;
      }

      case 'START_GAME': {
        if (msg.payload.settings && msg.payload.players) {
          this.applyGameStart(
            msg.payload.settings,
            msg.payload.players,
            msg.payload.startPingTimestamp,
            true,
            msg.payload.gameStartTimestamp,
            msg.payload.initialRadiusMeters
          );
        }
        break;
      }

      case 'PING': {
        if (msg.payload.record && msg.senderId !== this.playerId) {
          this.applyNewPing(msg.payload.record, msg.payload.nextPingTimestamp);
        }
        break;
      }

      case 'JOKER_ACTIVATE': {
        if (msg.senderId === this.playerId) break;
        const jokerType = msg.payload?.jokerType as JokerType | undefined;
        if (!jokerType) break;
        this.jokersUsedCount++;

        if (jokerType === 'DELAY' && msg.payload.nextPingTimestamp) {
          this.nextPingTimestamp = Math.max(this.nextPingTimestamp, msg.payload.nextPingTimestamp);
          this.updatePingCountdown();
          if (this.myRole === 'DETECTIVE') {
            this.audio.playTickSound();
            this.showToast(`ZEIT-JOKER: Mister X hat die nächste Ortung um +${this.DELAY_BONUS_SECONDS}s verzögert!`);
          }
        } else if (jokerType === 'BLACKOUT') {
          if (this.isHost) {
            this.hostPendingPingOverride = { type: 'BLACKOUT' };
          }
        } else if (jokerType === 'DECOY') {
          if (this.isHost && msg.payload.lat !== undefined && msg.payload.lng !== undefined) {
            this.hostPendingPingOverride = { type: 'DECOY', lat: msg.payload.lat, lng: msg.payload.lng };
          }
        } else if (jokerType === 'JAMMER' && msg.payload.jammerUntil) {
          this.applyJammer(msg.payload.jammerUntil, false);
        }
        break;
      }

      case 'TRANSIT_USED': {
        if (msg.senderId === this.playerId) break;
        this.transitTicketsUsed = msg.payload?.used || this.transitTicketsUsed + 1;
        this.audio.playTickSound();
        const maxTickets = this.settings.transitTicketsMax || 0;
        this.showToast(`ÖV-ALARM: Mister X nutzt Bus/Tram/Zug (${this.transitTicketsUsed}/${maxTickets})!`);
        break;
      }

      case 'GADGET_BOOST': {
        if (msg.senderId === this.playerId) break;
        if (msg.payload?.nextPingTimestamp) {
          this.nextPingTimestamp = Math.min(this.nextPingTimestamp, msg.payload.nextPingTimestamp);
          this.updatePingCountdown();
          this.audio.playTickSound();
          this.showToast(`FÄHRTEN-BOOST: ${msg.senderName} hat den nächsten Ping um -30s verkürzt!`);
        }
        break;
      }

      case 'CATCH': {
        if (msg.senderId !== this.playerId) {
          this.applyCatch(msg.payload.catcherName || 'Detektiv', msg.payload.stats);
        }
        break;
      }

      case 'END_GAME': {
        if (msg.senderId === this.playerId) break;

        if (msg.payload?.closeLobby) {
          this.leaveLobby();
          this.showToast('Der Host hat das Spiel und die Lobby beendet.');
          break;
        }

        if (msg.payload?.outcome === 'ESCAPED') {
          this.applyEscapeVictory(msg.payload.stats);
          break;
        }

        this.showRoleRevealModal = false;
        this.showCatchModal = false;
        this.showAbortModal = false;
        this.gameStatus = 'LOBBY';
        this.viewState = 'LOBBY';
        this.pings = [];
        this.lastPing = null;
        if (msg.payload?.restoredRadiusMeters) {
          this.settings.radiusMeters = msg.payload.restoredRadiusMeters;
        }
        this.releaseWakeLock();
        this.stopPingTimer();
        this.stopLocationHeartbeat();
        this.resetTacticalState();
        this.resetJokerState(true);
        this.resetRoundExtrasState();
        this.network.setTacticsSubscription(false);
        this.showToast(
          msg.payload?.aborted
            ? 'Der Host hat das laufende Spiel abgebrochen.'
            : 'Host hat die Runde beendet — Zurück in der Lobby.'
        );
        setTimeout(() => this.initLobbyMap(), 200);
        break;
      }
    }
  }

  private publishSyncState() {
    this.network.publishEvent({
      type: 'SYNC_STATE',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        settings: this.settings,
        gameStatus: this.gameStatus,
        players: this.players,
        pings: this.pings,
        nextPingTimestamp: this.nextPingTimestamp,
        jammerActiveUntil: this.jammerActiveUntil,
        gameStartTimestamp: this.gameStartTimestamp,
        initialRadiusMeters: this.initialRadiusMeters,
        transitTicketsUsed: this.transitTicketsUsed
      }
    });
  }

  private handleIncomingLocation(loc: { playerId: string; playerName?: string; role?: Role; lat: number; lng: number; accuracy?: number; heading?: number }) {
    if (loc.playerId === this.playerId) return;

    let player = this.players.find(p => p.id === loc.playerId);
    if (!player) {
      player = {
        id: loc.playerId,
        name: loc.playerName || 'Detektiv',
        role: loc.role || 'DETECTIVE',
        lat: loc.lat,
        lng: loc.lng,
        accuracy: loc.accuracy,
        heading: loc.heading,
        lastUpdated: Date.now(),
        isHost: false
      };
      this.players.push(player);
    } else {
      player.lat = loc.lat;
      player.lng = loc.lng;
      player.accuracy = loc.accuracy;
      player.heading = loc.heading;
      player.lastUpdated = Date.now();
      if (loc.role && player.role === 'UNASSIGNED') {
        player.role = loc.role;
      }
    }

    // Track Mister X's route on Host for post-game stats & escape replay
    if (this.gameStatus === 'PLAYING' && player.role === 'MISTER_X') {
      this.recordMisterXTrailPoint(loc.lat, loc.lng);
    }

    // Check out of bounds with buffer
    const distFromCenter = this.calculateDistance(loc.lat, loc.lng, this.settings.centerLat, this.settings.centerLng);
    const buffer = Math.max(25, Math.min(loc.accuracy || 10, 50));
    player.isOutOfBounds = distFromCenter > (this.settings.radiusMeters + buffer);

    // Visibility rules:
    // - Detective sees themselves and other Detectives live (unless Jammer Joker is active!).
    // - Detective DOES NOT see Mister X live (only periodic pings!).
    // - Mister X sees themselves and ALL Detectives live.
    const isMisterX = player.role === 'MISTER_X';
    const hiddenByJammer = this.gameStatus === 'PLAYING' && this.myRole === 'DETECTIVE' && this.isJammerActive();
    const shouldShow = (this.myRole === 'MISTER_X') || (!isMisterX && !hiddenByJammer) || (this.gameStatus !== 'PLAYING');

    if (shouldShow) {
      this.updatePlayerMapMarker(player);
    } else {
      const m = this.playerMarkers.get(player.id);
      if (m) {
        m.remove();
        this.playerMarkers.delete(player.id);
      }
    }

    if (this.gameStatus === 'PLAYING') {
      this.evaluateCatchRadius();
    }
  }

  // --- MAP MARKER UTILS ---

  private renderAllPlayerMarkers() {
    if (!this.gameMap) return;

    // Render self marker first
    if (this.myPlayer && this.myPlayer.lat !== undefined && this.myPlayer.lng !== undefined) {
      this.updatePlayerMapMarker(this.myPlayer);
    }

    // Render other players
    const hiddenByJammer = this.gameStatus === 'PLAYING' && this.myRole === 'DETECTIVE' && this.isJammerActive();
    this.players.forEach(p => {
      if (p.id === this.playerId) return;
      if (p.lat !== undefined && p.lng !== undefined) {
        const isMisterX = p.role === 'MISTER_X';
        const shouldShow = (this.myRole === 'MISTER_X') || (!isMisterX && !hiddenByJammer) || (this.gameStatus !== 'PLAYING');
        if (shouldShow) {
          this.updatePlayerMapMarker(p);
        } else {
          const m = this.playerMarkers.get(p.id);
          if (m) {
            m.remove();
            this.playerMarkers.delete(p.id);
          }
        }
      }
    });
  }

  private escapeHtml(str: string): string {
    return (str || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c] || c));
  }

  private updatePlayerMapMarker(player: Player) {
    if (!this.gameMap || player.lat === undefined || player.lng === undefined) return;

    const isMe = player.id === this.playerId;
    const isMisterX = player.role === 'MISTER_X';

    // In game, detectives must never see Mister X live (nor teammates during Jammer)
    if (
      this.gameStatus === 'PLAYING' &&
      this.myRole === 'DETECTIVE' &&
      !isMe &&
      (isMisterX || this.isJammerActive())
    ) {
      const existing = this.playerMarkers.get(player.id);
      if (existing) {
        existing.remove();
        this.playerMarkers.delete(player.id);
      }
      return;
    }

    let marker = this.playerMarkers.get(player.id);
    const latlng: L.LatLngTuple = [player.lat, player.lng];

    const incognitoSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11h18"/><path d="M5 11l2-6h10l2 6"/><circle cx="8.5" cy="16.5" r="2.5"/><circle cx="15.5" cy="16.5" r="2.5"/><path d="M11 16.5h2"/></svg>`;
    const navSelfSvg = `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg>`;
    const shieldSvg = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;

    const roleSvg = isMisterX ? incognitoSvg : (isMe ? navSelfSvg : shieldSvg);
    const safeName = this.escapeHtml(player.name);
    const label = isMe ? `${safeName} • DU` : (isMisterX ? `${safeName} • X` : safeName);

    const html = `
      <div class="player-custom-marker ${isMe ? 'is-me' : ''} ${isMisterX ? 'is-misterx' : 'is-detective'}">
        <div class="marker-badge">
          <span class="marker-icon">${roleSvg}</span>
        </div>
        <div class="marker-label">${label}</div>
      </div>
    `;

    const icon = L.divIcon({
      className: 'mx-custom-player-icon',
      html: html,
      iconSize: [72, 56],
      iconAnchor: [36, 42]
    });

    if (!marker) {
      marker = L.marker(latlng, { icon, zIndexOffset: isMe ? 1000 : 500 }).addTo(this.gameMap);
      this.playerMarkers.set(player.id, marker);
    } else {
      marker.setLatLng(latlng);
      marker.setIcon(icon);
    }
  }

  // --- DETECTIVE TACTICAL DRAWING ENGINE (MOBILE-FIRST, TACTICAL RED, DETECTIVE-ONLY) ---

  public toggleTacticalBar() {
    if (this.myRole !== 'DETECTIVE') return;
    if (this.isJammerActive()) {
      this.showToast(`Radar gestört (${this.jammerRemainingSeconds}s) — Taktik-Board blockiert!`);
      return;
    }
    this.tacticalBarOpen = !this.tacticalBarOpen;
    if (this.tacticalBarOpen) {
      this.closeAllDrawers();
      if (this.activeTacticalTool === 'NONE') {
        this.selectTacticalTool('ARROW');
      }
    } else {
      this.selectTacticalTool('NONE');
    }
  }

  public activateGoingQuickTool() {
    if (this.myRole !== 'DETECTIVE') return;
    if (this.isJammerActive()) {
      this.showToast(`Radar gestört (${this.jammerRemainingSeconds}s) — Markierung blockiert!`);
      return;
    }
    if (this.activeTacticalTool === 'GOING') {
      this.selectTacticalTool('NONE');
      return;
    }
    this.closeAllDrawers();
    this.tacticalBarOpen = true;
    this.activeTacticalTool = 'NONE';
    this.selectTacticalTool('GOING');
    this.showToast('Tippe jetzt auf die Karte, wohin du gehst!');
  }

  public closeTacticalBar() {
    this.tacticalBarOpen = false;
    this.selectTacticalTool('NONE');
  }

  public selectTacticalTool(tool: TacticalTool) {
    if (this.myRole !== 'DETECTIVE' && tool !== 'NONE') return;
    // Tapping an already-active tool toggles back to free map pan ('NONE')
    this.activeTacticalTool = (this.activeTacticalTool === tool && tool !== 'NONE') ? 'NONE' : tool;
    this.cancelActiveStroke();
    this.clearPendingArrowStart();

    if (this.gameMap) {
      if (
        this.activeTacticalTool === 'ARROW' ||
        this.activeTacticalTool === 'LINE' ||
        this.activeTacticalTool === 'ZONE'
      ) {
        this.gameMap.dragging.disable();
      } else {
        this.gameMap.dragging.enable();
      }

      // Disable doubleClickZoom while placing pings/arrows so rapid multi-tapping never zooms accidentally
      if (this.activeTacticalTool !== 'NONE') {
        this.gameMap.doubleClickZoom.disable();
      } else {
        this.gameMap.doubleClickZoom.enable();
      }
    }
  }

  public getTacticalHint(): string {
    switch (this.activeTacticalTool) {
      case 'GOING':
        return 'Tippen: „Dort gehe ich hin“ markieren (mehrfach möglich)';
      case 'PING':
        return 'Tippen: Rote Team-Pings schnell setzen (mehrfach)';
      case 'ARROW':
        return this.arrowPendingStart
          ? 'Jetzt Zielpunkt antippen für roten Pfeil'
          : 'Ziehen oder Start + Ziel antippen: Roter Pfeil';
      case 'LINE':
        return 'Finger ziehen: Rote Fluchtroute zeichnen';
      case 'ZONE':
        return 'Tippen (75m) oder ziehen: Roter Suchkreis';
      case 'SIGHTING':
        return 'Tippen: Rote Sichtung (!) melden';
      case 'SUSPECT':
        return 'Tippen: Roten Verdacht (?) setzen';
      case 'BLOCK':
        return 'Tippen: Weg gesperrt / abgedeckt (X)';
      default:
        return 'Karte frei verschieben & zoomen';
    }
  }

  public hasOwnTacticalItems(): boolean {
    return this.tacticalAnnotations.some(a => a.authorId === this.playerId);
  }

  private clearPendingArrowStart() {
    this.arrowPendingStart = null;
    if (this.arrowPendingMarker) {
      this.arrowPendingMarker.remove();
      this.arrowPendingMarker = null;
    }
  }

  private resetTacticalState() {
    this.tacticalBarOpen = false;
    this.activeTacticalTool = 'NONE';
    this.cancelActiveStroke();
    this.clearPendingArrowStart();
    this.tacticalLayers.forEach(layers => layers.forEach(l => l.remove()));
    this.tacticalLayers.clear();
    this.tacticalArrowUpdaters = [];
    this.tacticalAnnotations = [];
    if (this.gameMap) {
      try {
        this.gameMap.dragging.enable();
        this.gameMap.doubleClickZoom.enable();
      } catch (e) {}
    }
  }

  private cancelActiveStroke() {
    this.isDrawingTactical = false;
    this.currentStrokePoints = [];
    this.zoneStartLatLng = null;
    this.zoneDragged = false;
    if (this.previewHaloLine) {
      this.previewHaloLine.remove();
      this.previewHaloLine = null;
    }
    if (this.previewCoreLine) {
      this.previewCoreLine.remove();
      this.previewCoreLine = null;
    }
    if (this.previewArrowHead) {
      this.previewArrowHead.remove();
      this.previewArrowHead = null;
    }
    if (this.previewZoneHalo) {
      this.previewZoneHalo.remove();
      this.previewZoneHalo = null;
    }
    if (this.previewZoneCircle) {
      this.previewZoneCircle.remove();
      this.previewZoneCircle = null;
    }
  }

  private screenPointToLatLng(clientX: number, clientY: number): L.LatLng | null {
    if (!this.gameMap || !this.mapContainer?.nativeElement) return null;
    const el: HTMLElement = this.mapContainer.nativeElement;
    let ux = clientX;
    let uy = clientY;

    // If CSS fallback rotation is active on mapContainer, un-rotate touch point around element center
    if (el.style.transform && el.style.transform.includes('rotate(') && this.mapBearing !== 0) {
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const rad = (-this.mapBearing * Math.PI) / 180;
      const dx = clientX - cx;
      const dy = clientY - cy;
      ux = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
      uy = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
    }

    try {
      return this.gameMap.mouseEventToLatLng({ clientX: ux, clientY: uy } as MouseEvent);
    } catch (e) {
      return null;
    }
  }

  private isPopupOrControlTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return !!(target.closest('.leaflet-popup') || target.closest('.leaflet-control'));
  }

  private initTacticalDrawingEvents() {
    if (!this.mapContainer?.nativeElement) return;
    const el: HTMLElement = this.mapContainer.nativeElement;

    const isDragTool = () =>
      this.activeTacticalTool === 'ARROW' ||
      this.activeTacticalTool === 'LINE' ||
      this.activeTacticalTool === 'ZONE';

    const startStroke = (clientX: number, clientY: number) => {
      if (this.myRole !== 'DETECTIVE' || !this.gameMap || !isDragTool()) return;

      const latlng = this.screenPointToLatLng(clientX, clientY);
      if (!latlng) return;

      this.cancelActiveStroke();
      this.isDrawingTactical = true;

      if (this.activeTacticalTool === 'ARROW') {
        const pt: [number, number] = [Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))];
        this.currentStrokePoints = [pt];
        this.previewHaloLine = L.polyline([pt], {
          color: '#ffffff',
          weight: 7.5,
          opacity: 0.95,
          lineCap: 'round',
          interactive: false
        }).addTo(this.gameMap);
        this.previewCoreLine = L.polyline([pt], {
          color: '#dc2626',
          weight: 4,
          opacity: 1,
          lineCap: 'round',
          interactive: false
        }).addTo(this.gameMap);
      } else if (this.activeTacticalTool === 'LINE') {
        const pt: [number, number] = [Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))];
        this.currentStrokePoints = [pt];
        this.previewHaloLine = L.polyline([pt], {
          color: '#ffffff',
          weight: 7,
          opacity: 0.92,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(this.gameMap);
        this.previewCoreLine = L.polyline([pt], {
          color: '#dc2626',
          weight: 3.5,
          opacity: 1,
          dashArray: '8, 6',
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(this.gameMap);
      } else if (this.activeTacticalTool === 'ZONE') {
        this.zoneStartLatLng = latlng;
        this.currentZoneRadius = 75;
        this.zoneDragged = false;
        this.previewZoneHalo = L.circle(latlng, {
          radius: 75,
          color: '#ffffff',
          weight: 5.5,
          opacity: 0.9,
          fill: false,
          interactive: false
        }).addTo(this.gameMap);
        this.previewZoneCircle = L.circle(latlng, {
          radius: 75,
          color: '#dc2626',
          weight: 2.5,
          dashArray: '7, 6',
          fillColor: '#ef4444',
          fillOpacity: 0.16,
          interactive: false
        }).addTo(this.gameMap);
      }
    };

    const moveStroke = (clientX: number, clientY: number) => {
      if (!this.isDrawingTactical || !this.gameMap) return;
      const latlng = this.screenPointToLatLng(clientX, clientY);
      if (!latlng) return;

      if (this.activeTacticalTool === 'ARROW' && this.currentStrokePoints.length > 0) {
        const startPt = this.currentStrokePoints[0];
        const endPt: [number, number] = [Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))];
        this.currentStrokePoints = [startPt, endPt];
        this.previewHaloLine?.setLatLngs([startPt, endPt]);
        this.previewCoreLine?.setLatLngs([startPt, endPt]);
        const dist = this.calculateDistance(startPt[0], startPt[1], endPt[0], endPt[1]);
        if (dist >= 6) {
          const icon = this.createArrowIcon(startPt, endPt);
          if (!this.previewArrowHead) {
            this.previewArrowHead = L.marker(endPt, { icon, interactive: false, zIndexOffset: 460 }).addTo(this.gameMap);
          } else {
            this.previewArrowHead.setLatLng(endPt);
            this.previewArrowHead.setIcon(icon);
          }
        }
      } else if (this.activeTacticalTool === 'LINE' && this.currentStrokePoints.length > 0) {
        const last = this.currentStrokePoints[this.currentStrokePoints.length - 1];
        const dist = this.calculateDistance(last[0], last[1], latlng.lat, latlng.lng);
        if (dist >= 4 && this.currentStrokePoints.length < 110) {
          this.currentStrokePoints.push([Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))]);
          this.previewHaloLine?.setLatLngs(this.currentStrokePoints);
          this.previewCoreLine?.setLatLngs(this.currentStrokePoints);
        }
      } else if (this.activeTacticalTool === 'ZONE' && this.zoneStartLatLng) {
        const rawDist = this.calculateDistance(
          this.zoneStartLatLng.lat,
          this.zoneStartLatLng.lng,
          latlng.lat,
          latlng.lng
        );
        if (rawDist > 14) {
          this.zoneDragged = true;
        }
        const clamped = Math.min(400, Math.max(25, Math.round(rawDist)));
        this.currentZoneRadius = this.zoneDragged ? clamped : 75;
        this.previewZoneHalo?.setRadius(this.currentZoneRadius);
        this.previewZoneCircle?.setRadius(this.currentZoneRadius);
      }
    };

    const finishStroke = () => {
      if (!this.isDrawingTactical) return;
      this.ngZone.run(() => {
        if (this.activeTacticalTool === 'ARROW') {
          const pts = [...this.currentStrokePoints];
          this.cancelActiveStroke();
          const draggedDist =
            pts.length >= 2 ? this.calculateDistance(pts[0][0], pts[0][1], pts[1][0], pts[1][1]) : 0;

          if (pts.length >= 2 && draggedDist >= 8) {
            // Dragged straight arrow
            this.clearPendingArrowStart();
            const ann: TacticalAnnotation = {
              id: 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
              type: 'ARROW',
              authorId: this.playerId,
              authorName: this.playerName,
              timestamp: Date.now(),
              points: [pts[0], pts[1]]
            };
            this.addAndBroadcastTactical(ann);
          } else if (pts.length >= 1 && this.gameMap) {
            // 2-Tap mode: 1st tap sets start, 2nd tap completes arrow!
            const tapPt = pts[pts.length - 1];
            if (!this.arrowPendingStart) {
              this.arrowPendingStart = tapPt;
              const startIcon = L.divIcon({
                className: 'mx-tactic-div-icon',
                html: `<div class="tactic-arrow-pending-dot"></div>`,
                iconSize: [18, 18],
                iconAnchor: [9, 9]
              });
              this.arrowPendingMarker = L.marker(tapPt, {
                icon: startIcon,
                interactive: false,
                zIndexOffset: 470
              }).addTo(this.gameMap);
            } else {
              const startPt = this.arrowPendingStart;
              this.clearPendingArrowStart();
              if (this.calculateDistance(startPt[0], startPt[1], tapPt[0], tapPt[1]) >= 4) {
                const ann: TacticalAnnotation = {
                  id: 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
                  type: 'ARROW',
                  authorId: this.playerId,
                  authorName: this.playerName,
                  timestamp: Date.now(),
                  points: [startPt, tapPt]
                };
                this.addAndBroadcastTactical(ann);
              }
            }
          }
        } else if (this.activeTacticalTool === 'LINE') {
          const pts = [...this.currentStrokePoints];
          this.cancelActiveStroke();
          if (pts.length >= 2) {
            const ann: TacticalAnnotation = {
              id: 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
              type: 'LINE',
              authorId: this.playerId,
              authorName: this.playerName,
              timestamp: Date.now(),
              points: pts
            };
            this.addAndBroadcastTactical(ann);
          } else {
            this.showToast('Finger über die Karte ziehen für Freihand-Route');
          }
        } else if (this.activeTacticalTool === 'ZONE' && this.zoneStartLatLng) {
          const center = this.zoneStartLatLng;
          const radius = this.zoneDragged ? this.currentZoneRadius : 75;
          this.cancelActiveStroke();
          const ann: TacticalAnnotation = {
            id: 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
            type: 'ZONE',
            authorId: this.playerId,
            authorName: this.playerName,
            timestamp: Date.now(),
            lat: Number(center.lat.toFixed(6)),
            lng: Number(center.lng.toFixed(6)),
            radiusMeters: radius
          };
          this.addAndBroadcastTactical(ann);
        } else {
          this.cancelActiveStroke();
        }
      });
    };

    // Mobile Touch Listeners
    el.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        if (this.isPopupOrControlTarget(e.target)) return;
        if (e.touches.length >= 2) {
          this.cancelActiveStroke();
          return;
        }
        if (e.touches.length === 1 && this.myRole === 'DETECTIVE' && isDragTool()) {
          startStroke(e.touches[0].clientX, e.touches[0].clientY);
        }
      },
      { passive: true }
    );

    el.addEventListener(
      'touchmove',
      (e: TouchEvent) => {
        if (e.touches.length >= 2) {
          this.cancelActiveStroke();
          return;
        }
        if (this.isDrawingTactical && e.touches.length === 1) {
          if (e.cancelable) {
            e.preventDefault();
          }
          moveStroke(e.touches[0].clientX, e.touches[0].clientY);
        }
      },
      { passive: false }
    );

    el.addEventListener('touchend', () => {
      if (this.isDrawingTactical) {
        finishStroke();
      }
    });

    el.addEventListener('touchcancel', () => {
      this.cancelActiveStroke();
    });

    // Desktop Mouse Listeners (for PC / responsive testing)
    el.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.button !== 0 || this.isPopupOrControlTarget(e.target)) return;
      if (this.myRole === 'DETECTIVE' && isDragTool()) {
        startStroke(e.clientX, e.clientY);
      }
    });

    el.addEventListener('mousemove', (e: MouseEvent) => {
      if (this.isDrawingTactical) {
        moveStroke(e.clientX, e.clientY);
      }
    });

    el.addEventListener('mouseup', () => {
      if (this.isDrawingTactical) {
        finishStroke();
      }
    });
  }

  private placeTacticalStamp(
    type: 'GOING' | 'PING' | 'SUSPECT' | 'SIGHTING' | 'BLOCK',
    lat: number,
    lng: number
  ) {
    if (this.myRole !== 'DETECTIVE') return;
    const ann: TacticalAnnotation = {
      id: 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type,
      authorId: this.playerId,
      authorName: this.playerName,
      timestamp: Date.now(),
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6))
    };

    // For GOING ("Dort gehe ich hin"), attach detective's current GPS position so a red vector arrow points to the target!
    if (type === 'GOING' && this.currentLat !== null && this.currentLng !== null) {
      ann.originLat = Number(this.currentLat.toFixed(6));
      ann.originLng = Number(this.currentLng.toFixed(6));
    }

    this.addAndBroadcastTactical(ann);
  }

  private addAndBroadcastTactical(ann: TacticalAnnotation) {
    if (this.myRole !== 'DETECTIVE') return;
    if ('vibrate' in navigator) {
      navigator.vibrate(25);
    }
    this.applyTacticalAdd(ann);
    this.network.publishTactical({
      action: 'ADD',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      annotation: ann
    });
  }

  public undoMyLastTactical() {
    if (this.myRole !== 'DETECTIVE') return;
    for (let i = this.tacticalAnnotations.length - 1; i >= 0; i--) {
      if (this.tacticalAnnotations[i].authorId === this.playerId) {
        this.removeTacticalAnnotation(this.tacticalAnnotations[i].id, true);
        this.showToast('Letzte Einzeichnung rückgängig gemacht');
        return;
      }
    }
  }

  public removeTacticalAnnotation(id: string, broadcast = true) {
    const layers = this.tacticalLayers.get(id);
    if (layers) {
      layers.forEach(l => l.remove());
      this.tacticalLayers.delete(id);
    }
    this.tacticalAnnotations = this.tacticalAnnotations.filter(a => a.id !== id);
    if (broadcast && this.myRole === 'DETECTIVE') {
      this.network.publishTactical({
        action: 'REMOVE',
        senderId: this.playerId,
        senderName: this.playerName,
        timestamp: Date.now(),
        annotationId: id
      });
    }
  }

  public clearAllTactical(broadcast = true) {
    if (this.tacticalAnnotations.length === 0) return;
    this.clearPendingArrowStart();
    this.tacticalLayers.forEach(layers => layers.forEach(l => l.remove()));
    this.tacticalLayers.clear();
    this.tacticalArrowUpdaters = [];
    this.tacticalAnnotations = [];
    if (broadcast && this.myRole === 'DETECTIVE') {
      this.network.publishTactical({
        action: 'CLEAR_ALL',
        senderId: this.playerId,
        senderName: this.playerName,
        timestamp: Date.now()
      });
      this.showToast('Alle Taktik-Einzeichnungen gelöscht');
    }
  }

  private handleTacticalEvent(msg: TacticalEventMessage) {
    // Strict role guard: Mister X never processes or renders Detective tactical drawings
    if (this.myRole !== 'DETECTIVE' || this.viewState !== 'GAME') return;

    switch (msg.action) {
      case 'ADD': {
        if (msg.annotation && msg.senderId !== this.playerId) {
          const added = this.applyTacticalAdd(msg.annotation);
          if (added) {
            const labelMap: Record<TacticalAnnotationType, string> = {
              GOING: 'geht zu markiertem Ziel!',
              PING: 'hat einen roten Ping gesetzt',
              ARROW: 'hat einen Richtungspfeil gesetzt',
              LINE: 'hat eine Fluchtroute gezeichnet',
              ZONE: 'hat ein Suchgebiet markiert',
              SIGHTING: 'meldet SICHTUNG (!)',
              SUSPECT: 'hat Verdacht (?) markiert',
              BLOCK: 'hat Weg gesperrt (X)'
            };
            this.showToast(`${msg.senderName} ${labelMap[msg.annotation.type]}`);
          }
        }
        break;
      }
      case 'REMOVE': {
        if (msg.annotationId && msg.senderId !== this.playerId) {
          this.removeTacticalAnnotation(msg.annotationId, false);
        }
        break;
      }
      case 'CLEAR_ALL': {
        if (msg.senderId !== this.playerId) {
          this.clearAllTactical(false);
          this.showToast(`${msg.senderName} hat die Taktik-Karte geleert`);
        }
        break;
      }
      case 'REQUEST_SYNC': {
        if (msg.senderId !== this.playerId) {
          if (this.tacticalAnnotations.length > 0) {
            this.network.publishTactical({
              action: 'SYNC',
              senderId: this.playerId,
              senderName: this.playerName,
              timestamp: Date.now(),
              annotations: this.tacticalAnnotations
            });
          }
          if (this.isDetectiveLeader() && this.detectiveGadgetDrops.length > 0) {
            this.network.publishTactical({
              action: 'GADGET_SYNC',
              senderId: this.playerId,
              senderName: this.playerName,
              timestamp: Date.now(),
              gadgetDrops: this.detectiveGadgetDrops
            });
          }
        }
        break;
      }
      case 'SYNC': {
        if (msg.annotations && msg.senderId !== this.playerId) {
          msg.annotations.forEach(a => this.applyTacticalAdd(a));
        }
        break;
      }
      case 'RADIO': {
        if (msg.senderId !== this.playerId && msg.radioText) {
          const rec: RadioMessageRecord = {
            id: msg.radioId || ('r_' + msg.timestamp),
            senderId: msg.senderId,
            senderName: msg.senderName,
            text: msg.radioText,
            timestamp: msg.timestamp
          };
          this.receiveDetectiveRadio(rec);
        }
        break;
      }
      case 'GADGET_SYNC': {
        if (msg.senderId !== this.playerId && Array.isArray(msg.gadgetDrops)) {
          this.detectiveGadgetDrops = msg.gadgetDrops;
          this.renderDetectiveGadgetDrops();
        }
        break;
      }
      case 'GADGET_COLLECT': {
        if (msg.senderId !== this.playerId && msg.gadgetDropId) {
          this.removeDetectiveGadgetDropById(msg.gadgetDropId);
          if (this.isDetectiveLeader() && this.detectiveGadgetDrops.length < 2) {
            this.scheduleDetectiveGadgetRespawn();
          }
        }
        break;
      }
    }
  }

  private applyTacticalAdd(ann: TacticalAnnotation): boolean {
    if (this.tacticalAnnotations.some(a => a.id === ann.id)) return false;
    // Allow up to 150 active pings & arrows simultaneously
    if (this.tacticalAnnotations.length >= 150) {
      const oldest = this.tacticalAnnotations[0];
      this.removeTacticalAnnotation(oldest.id, false);
    }
    this.tacticalAnnotations.push(ann);
    this.renderTacticalAnnotation(ann);
    return true;
  }

  private buildTacticalPopup(ann: TacticalAnnotation, title: string): HTMLElement {
    const container = document.createElement('div');
    container.className = 'mx-tactic-popup';
    const timeStr = new Date(ann.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    container.innerHTML = `
      <div class="mx-tactic-popup-title">${this.escapeHtml(title)}</div>
      <div class="mx-tactic-popup-meta">Von ${this.escapeHtml(ann.authorName)} • ${timeStr}</div>
      <button type="button" class="mx-tactic-popup-del">Eintrag löschen</button>
    `;
    const btn = container.querySelector('.mx-tactic-popup-del');
    if (btn) {
      L.DomEvent.on(btn as HTMLElement, 'click', (ev: Event) => {
        L.DomEvent.stopPropagation(ev);
        this.ngZone.run(() => {
          this.gameMap?.closePopup();
          this.removeTacticalAnnotation(ann.id, true);
        });
      });
    }
    return container;
  }

  private renderTacticalAnnotation(ann: TacticalAnnotation) {
    if (!this.gameMap || this.myRole !== 'DETECTIVE') return;

    const layers: L.Layer[] = [];
    const safeAuthor = this.escapeHtml(ann.authorName);

    if ((ann.type === 'LINE' || ann.type === 'ARROW') && ann.points && ann.points.length >= 2) {
      const isArrow = ann.type === 'ARROW';
      const halo = L.polyline(ann.points, {
        color: '#ffffff',
        weight: isArrow ? 7.5 : 7,
        opacity: 0.94,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(this.gameMap);

      const core = L.polyline(ann.points, {
        color: '#dc2626',
        weight: isArrow ? 4 : 3.5,
        opacity: 1,
        dashArray: isArrow ? undefined : '8, 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(this.gameMap);

      const popupEl = this.buildTacticalPopup(ann, isArrow ? 'Richtungspfeil' : 'Fluchtroute / Linie');
      halo.bindPopup(popupEl);
      core.bindPopup(popupEl);

      // Red start anchor dot
      const startPt = ann.points[0];
      const startIcon = L.divIcon({
        className: 'mx-tactic-div-icon',
        html: `<div class="tactic-line-start"></div>`,
        iconSize: [12, 12],
        iconAnchor: [6, 6]
      });
      const startMarker = L.marker(startPt, { icon: startIcon, interactive: false }).addTo(this.gameMap);

      // Red directional arrowhead at endpoint
      const endPt = ann.points[ann.points.length - 1];
      const prevPt = ann.points[ann.points.length - 2];
      const arrowMarker = L.marker(endPt, {
        icon: this.createArrowIcon(prevPt, endPt),
        zIndexOffset: 430
      }).addTo(this.gameMap);
      arrowMarker.bindPopup(popupEl);

      const updateArrow = () => {
        if (!this.gameMap || !this.tacticalLayers.has(ann.id)) return;
        this.updateArrowMarkerElement(arrowMarker, prevPt, endPt);
      };
      this.tacticalArrowUpdaters.push(updateArrow);

      layers.push(halo, core, startMarker, arrowMarker);
    } else if (ann.type === 'ZONE' && ann.lat !== undefined && ann.lng !== undefined) {
      const radius = ann.radiusMeters || 75;
      const center: L.LatLngTuple = [ann.lat, ann.lng];

      const haloCircle = L.circle(center, {
        radius,
        color: '#ffffff',
        weight: 5.5,
        opacity: 0.88,
        fill: false,
        interactive: false
      }).addTo(this.gameMap);

      const zoneCircle = L.circle(center, {
        radius,
        color: '#dc2626',
        weight: 2.5,
        dashArray: '7, 6',
        fillColor: '#ef4444',
        fillOpacity: 0.14
      }).addTo(this.gameMap);

      const popupEl = this.buildTacticalPopup(ann, `Suchgebiet (${radius}m)`);
      zoneCircle.bindPopup(popupEl);

      const labelIcon = L.divIcon({
        className: 'mx-tactic-div-icon',
        html: `<div class="tactic-zone-tag">? ${radius}m • ${safeAuthor}</div>`,
        iconSize: [126, 24],
        iconAnchor: [63, 12]
      });
      const labelMarker = L.marker(center, { icon: labelIcon, zIndexOffset: 420 }).addTo(this.gameMap);
      labelMarker.bindPopup(popupEl);

      layers.push(haloCircle, zoneCircle, labelMarker);
    } else if (ann.lat !== undefined && ann.lng !== undefined) {
      const center: L.LatLngTuple = [ann.lat, ann.lng];
      let svg = '';
      let tagText = '';
      let popupTitle = '';
      let variantClass = '';
      let hasPulse = false;

      if (ann.type === 'GOING') {
        variantClass = 'is-going';
        hasPulse = true;
        tagText = `Gehe hin • ${safeAuthor}`;
        popupTitle = `${ann.authorName}: Dort gehe ich hin`;
        svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>`;

        // Draw dashed red movement vector from detective's origin GPS position to destination
        if (ann.originLat !== undefined && ann.originLng !== undefined) {
          const moveDist = this.calculateDistance(ann.originLat, ann.originLng, ann.lat, ann.lng);
          if (moveDist >= 10) {
            const origPt: [number, number] = [ann.originLat, ann.originLng];
            const destPt: [number, number] = [ann.lat, ann.lng];
            const moveHalo = L.polyline([origPt, destPt], {
              color: '#ffffff',
              weight: 5.5,
              opacity: 0.85,
              lineCap: 'round',
              interactive: false
            }).addTo(this.gameMap);
            const moveLine = L.polyline([origPt, destPt], {
              color: '#dc2626',
              weight: 2.8,
              opacity: 0.95,
              dashArray: '5, 7',
              lineCap: 'round'
            }).addTo(this.gameMap);
            moveLine.bindPopup(this.buildTacticalPopup(ann, popupTitle));

            const midPt: [number, number] = [
              (ann.originLat + ann.lat) / 2,
              (ann.originLng + ann.lng) / 2
            ];
            const midArrow = L.marker(midPt, {
              icon: this.createArrowIcon(origPt, destPt),
              interactive: false,
              zIndexOffset: 425
            }).addTo(this.gameMap);
            const updateMidArrow = () => {
              if (!this.gameMap || !this.tacticalLayers.has(ann.id)) return;
              this.updateArrowMarkerElement(midArrow, origPt, destPt);
            };
            this.tacticalArrowUpdaters.push(updateMidArrow);

            layers.push(moveHalo, moveLine, midArrow);
          }
        }
      } else if (ann.type === 'PING') {
        variantClass = 'is-ping';
        hasPulse = true;
        tagText = `Ping • ${safeAuthor}`;
        popupTitle = 'Roter Team-Ping';
        svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49"/><path d="M7.76 16.24a6 6 0 0 1 0-8.49"/></svg>`;
      } else if (ann.type === 'SUSPECT') {
        variantClass = 'is-suspect';
        tagText = `Verdacht • ${safeAuthor}`;
        popupTitle = 'Verdacht (?)';
        svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 1.6-2.5 2-2.5 3.8"/><circle cx="12" cy="16.8" r="0.6" fill="currentColor"/></svg>`;
      } else if (ann.type === 'SIGHTING') {
        variantClass = 'is-sighting';
        hasPulse = true;
        tagText = `Sichtung! • ${safeAuthor}`;
        popupTitle = 'Sichtung (!)';
        svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="3"/></svg>`;
      } else {
        variantClass = 'is-block';
        tagText = `Sperre • ${safeAuthor}`;
        popupTitle = 'Weg gesperrt / Abgedeckt';
        svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/><line x1="15.5" y1="8.5" x2="8.5" y2="15.5"/></svg>`;
      }

      const pinHtml = `
        <div class="tactic-stamp-marker ${variantClass}">
          ${hasPulse ? '<div class="tactic-pulse-ring"></div>' : ''}
          <div class="tactic-stamp-badge">${svg}</div>
          <div class="tactic-stamp-label">${tagText}</div>
        </div>
      `;

      const icon = L.divIcon({
        className: 'mx-tactic-div-icon',
        html: pinHtml,
        iconSize: [96, 54],
        iconAnchor: [48, 16]
      });

      const marker = L.marker(center, { icon, zIndexOffset: 460 }).addTo(this.gameMap);
      marker.bindPopup(this.buildTacticalPopup(ann, popupTitle));
      layers.push(marker);
    }

    if (layers.length > 0) {
      this.tacticalLayers.set(ann.id, layers);
    }
  }

  private computeArrowAngleDeg(prevPt: [number, number], endPt: [number, number]): number {
    if (this.gameMap) {
      try {
        const p1 = this.gameMap.latLngToContainerPoint(prevPt);
        const p2 = this.gameMap.latLngToContainerPoint(endPt);
        return Math.round((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI + 90);
      } catch (e) {}
    }
    return 0;
  }

  private updateArrowMarkerElement(marker: L.Marker, prevPt: [number, number], endPt: [number, number]) {
    const iconEl = marker.getElement();
    if (!iconEl) return;
    const headEl = iconEl.querySelector('.tactic-arrow-head') as HTMLElement | null;
    if (headEl) {
      headEl.style.transform = `rotate(${this.computeArrowAngleDeg(prevPt, endPt)}deg)`;
    }
  }

  private createArrowIcon(prevPt: [number, number], endPt: [number, number]): L.DivIcon {
    const angleDeg = this.computeArrowAngleDeg(prevPt, endPt);
    return L.divIcon({
      className: 'mx-tactic-div-icon',
      html: `
        <div class="tactic-arrow-head" style="transform: rotate(${angleDeg}deg)">
          <svg viewBox="0 0 24 24" width="24" height="24">
            <path d="M12 2 L21 20 L12 15.5 L3 20 Z" fill="#dc2626" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>
          </svg>
        </div>
      `,
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });
  }

  private refreshTacticalArrowheads() {
    this.tacticalArrowUpdaters.forEach(fn => fn());
  }

  // --- SIMULATOR / TEST-MODUS CONTROLS ---

  public toggleSimulationMode() {
    if (!this.settings.isTestLobby) {
      this.simulationMode = false;
      this.showToast('Test-Modus ist nur in einer Test-Lobby verfügbar.');
      return;
    }
    this.simulationMode = !this.simulationMode;
    if (this.simulationMode) {
      if (this.activeTacticalTool !== 'NONE') {
        this.selectTacticalTool('NONE');
      }
      this.showToast('Test-Modus aktiv — Klicke auf die Karte zum Bewegen');
    } else {
      this.showToast('Test-Modus beendet — Echtes GPS aktiv');
    }
  }

  public simulateStep(direction: 'N' | 'S' | 'E' | 'W') {
    if (!this.settings.isTestLobby) return;
    if (!this.currentLat || !this.currentLng) {
      this.currentLat = this.settings.centerLat;
      this.currentLng = this.settings.centerLng;
    }

    const step = 0.0003; // approx 30 meters
    let newLat = this.currentLat;
    let newLng = this.currentLng;

    if (direction === 'N') newLat += step;
    if (direction === 'S') newLat -= step;
    if (direction === 'E') newLng += step * 1.5;
    if (direction === 'W') newLng -= step * 1.5;

    this.simulateMove(newLat, newLng);
  }

  private simulateMove(lat: number, lng: number) {
    this.currentLat = lat;
    this.currentLng = lng;
    this.onPositionUpdate(lat, lng, 10, 0);
    this.network.publishLocation(lat, lng, 10, 0);
  }

  // --- MATH & UTILITIES ---

  // Haversine formula in meters
  public calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3; // Earth radius in meters
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
    const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

    const a =
      Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
      Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
  }

  // Calculate cardinal direction (N, NO, O, SO, S, SW, W, NW)
  public getDirectionToMisterX(): string {
    if (!this.currentLat || !this.currentLng || !this.lastPing) return '';
    const dLat = this.lastPing.lat - this.currentLat;
    const dLng = this.lastPing.lng - this.currentLng;
    const angle = (Math.atan2(dLng, dLat) * 180) / Math.PI;
    const normalized = (angle + 360) % 360;

    const directions = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
    const index = Math.round(normalized / 45) % 8;
    return directions[index];
  }

  public formatSeconds(totalSecs: number): string {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  public showToast(text: string) {
    this.notificationText = text;
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    this.notificationTimer = setTimeout(() => {
      this.notificationText = '';
    }, 4000);
  }

  public toggleMute() {
    this.soundMuted = !this.soundMuted;
    this.audio.setSoundEnabled(!this.soundMuted);
  }

  public togglePingHistory() {
    this.showPingHistory = !this.showPingHistory;
    if (this.showPingHistory) {
      this.showPlayerListDrawer = false;
      this.showMapStylePicker = false;
      this.jokerDrawerOpen = false;
      this.closeTacticalBar();
    }
  }

  public togglePlayerListDrawer() {
    this.showPlayerListDrawer = !this.showPlayerListDrawer;
    if (this.showPlayerListDrawer) {
      this.showPingHistory = false;
      this.showMapStylePicker = false;
      this.jokerDrawerOpen = false;
      this.detectiveGadgetDrawerOpen = false;
      this.showRadioPopover = false;
      this.closeTacticalBar();
    }
  }

  public closeAllDrawers() {
    this.showPingHistory = false;
    this.showPlayerListDrawer = false;
    this.showMapStylePicker = false;
    this.jokerDrawerOpen = false;
    this.detectiveGadgetDrawerOpen = false;
    this.showRadioPopover = false;
  }

  public centerOnPing(ping: PingRecord) {
    if (!this.gameMap || ping.suppressed) return;
    this.gameMap.setView([ping.lat, ping.lng], 16);
    this.closeAllDrawers();
    this.showToast(`Auf Ping #${ping.pingNumber} zentriert`);
  }

  public closeRoleRevealModal() {
    this.showRoleRevealModal = false;
  }

  public setMapBearing(deg: number, notify = true) {
    this.mapBearing = Math.round((deg % 360 + 360) % 360);

    let rotated = false;
    if (this.gameMap && typeof (this.gameMap as any).setBearing === 'function') {
      try {
        (this.gameMap as any).setBearing(this.mapBearing);
        rotated = true;
      } catch (e) {
        console.warn('Native setBearing error:', e);
      }
    }

    if (!rotated && this.mapContainer?.nativeElement) {
      this.mapContainer.nativeElement.style.transform = `rotate(${this.mapBearing}deg)`;
      this.mapContainer.nativeElement.style.transformOrigin = 'center center';
    }

    this.refreshTacticalArrowheads();

    if (notify) {
      if (this.mapBearing === 0) {
        this.showToast('Karte nach Norden ausgerichtet (0°)');
      } else {
        this.showToast(`Ausrichtung: ${this.mapBearing}°`);
      }
    }
  }

  public rotateMap(delta: number) {
    this.setMapBearing(this.mapBearing + delta, true);
  }

  public resetNorth() {
    this.setMapBearing(0, true);
  }

  private touchStartAngle = 0;
  private touchStartBearing = 0;
  private isTwoFingerRotating = false;

  private initTouchRotation() {
    if (!this.mapContainer?.nativeElement) return;
    const el = this.mapContainer.nativeElement;

    el.addEventListener('touchstart', (e: TouchEvent) => {
      if (e.touches.length === 2) {
        this.isTwoFingerRotating = true;
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        this.touchStartAngle = Math.atan2(dy, dx) * (180 / Math.PI);
        this.touchStartBearing = this.mapBearing;
      }
    }, { passive: true });

    el.addEventListener('touchmove', (e: TouchEvent) => {
      if (this.isTwoFingerRotating && e.touches.length === 2) {
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const currentAngle = Math.atan2(dy, dx) * (180 / Math.PI);
        const delta = currentAngle - this.touchStartAngle;
        const newBearing = Math.round((this.touchStartBearing - delta) % 360 + 360) % 360;
        this.setMapBearing(newBearing, false);
      }
    }, { passive: true });

    el.addEventListener('touchend', (e: TouchEvent) => {
      if (e.touches.length < 2) {
        this.isTwoFingerRotating = false;
      }
    }, { passive: true });
  }

  private async requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLockSentinel = await (navigator as any).wakeLock.request('screen');
        this.wakeLockSentinel.addEventListener('release', () => {
          this.wakeLockSentinel = null;
        });
      }
    } catch (e) {}
  }

  private releaseWakeLock() {
    if (this.wakeLockSentinel) {
      try {
        this.wakeLockSentinel.release();
      } catch (e) {}
      this.wakeLockSentinel = null;
    }
  }

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      if (this.viewState === 'GAME') {
        this.requestWakeLock();
      }

      if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            this.ngZone.run(() => {
              this.currentLat = pos.coords.latitude;
              this.currentLng = pos.coords.longitude;
              this.gpsAccuracy = Math.round(pos.coords.accuracy);
              this.onPositionUpdate(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, pos.coords.heading || 0);
            });
          },
          () => {},
          { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
        );
      }

      if (this.roomCode && !this.network.isConnected()) {
        this.network.reconnect();
      }

      if (!this.isHost && this.roomCode && this.viewState !== 'GAME') {
        this.network.publishEvent({
          type: 'REQUEST_SYNC',
          senderId: this.playerId,
          senderName: this.playerName,
          timestamp: Date.now(),
          payload: {}
        });
      }

      if (this.viewState === 'GAME' && this.myRole === 'DETECTIVE' && this.roomCode) {
        this.network.publishTactical({
          action: 'REQUEST_SYNC',
          senderId: this.playerId,
          senderName: this.playerName,
          timestamp: Date.now()
        });
      }
    }
  };

  private handleOnline = () => {
    if (this.roomCode) {
      this.network.reconnect();
    }
  };

  // --- MISTER X JOKER ENGINE (RADIUS-SCALED PROBABILITY & DROPS) ---

  public getJokerScaling(): {
    maxDrops: number;
    dropChance: number;
    dropChancePct: number;
    respawnSeconds: number;
    walkStepMeters: number;
    rarityLabel: string;
  } {
    const r = this.settings?.radiusMeters || 800;
    if (r <= 400) {
      return {
        maxDrops: 1,
        dropChance: 0.4,
        dropChancePct: 40,
        respawnSeconds: 150,
        walkStepMeters: 700,
        rarityLabel: 'Sehr selten'
      };
    }
    if (r <= 650) {
      return {
        maxDrops: 1,
        dropChance: 0.65,
        dropChancePct: 65,
        respawnSeconds: 120,
        walkStepMeters: 650,
        rarityLabel: 'Selten'
      };
    }
    if (r <= 1000) {
      return {
        maxDrops: 2,
        dropChance: 0.8,
        dropChancePct: 80,
        respawnSeconds: 120,
        walkStepMeters: 600,
        rarityLabel: 'Ausgewogen'
      };
    }
    if (r <= 1600) {
      return {
        maxDrops: 3,
        dropChance: 0.9,
        dropChancePct: 90,
        respawnSeconds: 90,
        walkStepMeters: 550,
        rarityLabel: 'Häufig'
      };
    }
    if (r <= 2500) {
      return {
        maxDrops: 4,
        dropChance: 1.0,
        dropChancePct: 100,
        respawnSeconds: 75,
        walkStepMeters: 500,
        rarityLabel: 'Sehr häufig'
      };
    }
    return {
      maxDrops: 5,
      dropChance: 1.0,
      dropChancePct: 100,
      respawnSeconds: 60,
      walkStepMeters: 450,
      rarityLabel: 'Maximal'
    };
  }

  public get jokerWalkStepMeters(): number {
    return this.getJokerScaling().walkStepMeters;
  }

  public toggleJokersSetting() {
    if (!this.isHost) return;
    this.settings.jokersEnabled = this.settings.jokersEnabled === false;
    this.broadcastSettings();
  }

  public getTotalJokerCount(): number {
    return (
      this.jokerInventory.BLACKOUT +
      this.jokerInventory.DECOY +
      this.jokerInventory.JAMMER +
      this.jokerInventory.DELAY
    );
  }

  public getJokerMeta(type: JokerType): {
    type: JokerType;
    title: string;
    shortTag: string;
    desc: string;
    accent: string;
    svg: string;
  } {
    switch (type) {
      case 'BLACKOUT':
        return {
          type,
          title: 'Blackout',
          shortTag: 'BLK',
          desc: 'Nächster Radar-Ping fällt komplett aus.',
          accent: '#a855f7',
          svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`
        };
      case 'DECOY':
        return {
          type,
          title: 'Phantom-Ping',
          shortTag: 'KÖD',
          desc: 'Nächster Ping sendet deinen Köder-Ort.',
          accent: '#f59e0b',
          svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg>`
        };
      case 'JAMMER':
        return {
          type,
          title: 'Störsender',
          shortTag: 'STÖ',
          desc: '45s Blindheit: Team-Pins & Taktik gestört.',
          accent: '#ef4444',
          svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`
        };
      case 'DELAY':
        return {
          type,
          title: '+60s Aufschub',
          shortTag: '+60',
          desc: 'Verzögert den nächsten Ping um +60s.',
          accent: '#06b6d4',
          svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`
        };
    }
  }

  public toggleJokerDrawer() {
    if (this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    this.jokerDrawerOpen = !this.jokerDrawerOpen;
    if (this.jokerDrawerOpen) {
      this.showPingHistory = false;
      this.showPlayerListDrawer = false;
      this.showMapStylePicker = false;
    }
  }

  public isJammerActive(): boolean {
    return this.jammerActiveUntil > Date.now();
  }

  private updateJammerCountdown() {
    if (this.jammerActiveUntil <= 0) {
      this.jammerRemainingSeconds = 0;
      return;
    }
    const remaining = Math.max(0, Math.ceil((this.jammerActiveUntil - Date.now()) / 1000));
    const wasActive = this.jammerRemainingSeconds > 0;
    this.jammerRemainingSeconds = remaining;

    if (remaining === 0 && wasActive) {
      this.jammerActiveUntil = 0;
      if (this.myRole === 'DETECTIVE') {
        this.renderAllPlayerMarkers();
        this.showToast('Radar-Störung beendet — Team-Ortung wieder aktiv!');
      } else if (this.myRole === 'MISTER_X') {
        this.showToast('Störsender abgelaufen.');
      }
    }
  }

  private applyJammer(until: number, silent = false) {
    this.jammerActiveUntil = until;
    this.updateJammerCountdown();

    if (this.myRole === 'DETECTIVE') {
      this.closeTacticalBar();
      this.renderAllPlayerMarkers();
      if (!silent) {
        this.audio.playJokerActivateSound();
        this.showToast(`RADAR-STÖRUNG! Team-Pins & Taktik für ${this.jammerRemainingSeconds}s blockiert!`);
      }
    }
  }

  private spawnInitialJokerDrops() {
    if (this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    this.clearJokerDropMarkers();
    this.jokerDrops = [];

    const scaling = this.getJokerScaling();
    const pool: JokerType[] = ['BLACKOUT', 'DECOY', 'JAMMER', 'DELAY'];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    // Roll each drop slot against the radius-dependent spawn probability
    for (let slot = 0; slot < scaling.maxDrops; slot++) {
      if (Math.random() <= scaling.dropChance) {
        const type = pool[slot % pool.length];
        this.spawnSingleJokerDrop(type, false);
      }
    }

    this.renderJokerDrops();
    if (this.jokerDrops.length < scaling.maxDrops) {
      this.scheduleJokerDropAttempt();
    }
  }

  private scheduleJokerDropAttempt() {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    const scaling = this.getJokerScaling();
    if (this.jokerDrops.length >= scaling.maxDrops) return;
    if (this.jokerRespawnTimers.length > 0) return;

    const timer = setTimeout(() => {
      this.jokerRespawnTimers = [];
      if (this.gameStatus !== 'PLAYING' || this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;

      const currentScaling = this.getJokerScaling();
      if (this.jokerDrops.length < currentScaling.maxDrops && Math.random() <= currentScaling.dropChance) {
        this.spawnSingleJokerDrop(undefined, true);
        this.saveJokerState();
        this.showToast('Neuer Joker-Drop auf der Karte erschienen!');
      }

      if (this.jokerDrops.length < currentScaling.maxDrops) {
        this.scheduleJokerDropAttempt();
      }
    }, scaling.respawnSeconds * 1000);

    this.jokerRespawnTimers.push(timer);
  }

  private spawnSingleJokerDrop(forcedType?: JokerType, renderNow = true) {
    if (this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    if (this.jokerDrops.length >= this.getJokerScaling().maxDrops) return;

    const allTypes: JokerType[] = ['BLACKOUT', 'DECOY', 'JAMMER', 'DELAY'];
    const type = forcedType || allTypes[Math.floor(Math.random() * allTypes.length)];

    const centerLat = this.settings.centerLat;
    const centerLng = this.settings.centerLng;
    const radius = Math.max(150, this.settings.radiusMeters || 800);
    const minPlayerDist = Math.min(80, Math.max(35, radius * 0.12));
    const minDropSep = Math.min(160, Math.max(50, radius * 0.2));
    const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));

    let bestLat = centerLat;
    let bestLng = centerLng;

    for (let attempt = 0; attempt < 18; attempt++) {
      // Uniform-ish area distribution inside [18% .. 84%] of zone radius
      const frac = 0.18 + Math.sqrt(Math.random()) * 0.66;
      const distMeters = radius * frac;
      const angle = Math.random() * Math.PI * 2;
      const candLat = centerLat + (distMeters * Math.cos(angle)) / 111320;
      const candLng = centerLng + (distMeters * Math.sin(angle)) / (111320 * cosLat);

      const farFromPlayer =
        this.currentLat === null ||
        this.currentLng === null ||
        this.calculateDistance(this.currentLat, this.currentLng, candLat, candLng) >= minPlayerDist;

      const farFromDrops = this.jokerDrops.every(
        d => this.calculateDistance(d.lat, d.lng, candLat, candLng) >= minDropSep
      );

      bestLat = candLat;
      bestLng = candLng;
      if (farFromPlayer && farFromDrops) break;
    }

    const drop: JokerDrop = {
      id: 'jd_' + Math.random().toString(36).substring(2, 9),
      type,
      lat: bestLat,
      lng: bestLng,
      spawnedAt: Date.now()
    };

    this.jokerDrops.push(drop);
    if (renderNow) {
      this.renderSingleJokerDropMarker(drop);
    }
  }

  private clearJokerDropMarkers() {
    this.jokerDropMarkers.forEach(m => m.remove());
    this.jokerDropMarkers.clear();
  }

  private renderJokerDrops() {
    if (!this.gameMap || this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    this.clearJokerDropMarkers();
    this.jokerDrops.forEach(d => this.renderSingleJokerDropMarker(d));
  }

  private renderSingleJokerDropMarker(drop: JokerDrop) {
    if (!this.gameMap || this.myRole !== 'MISTER_X') return;
    const meta = this.getJokerMeta(drop.type);

    const html = `
      <div class="joker-drop-marker" style="--joker-accent: ${meta.accent}">
        <div class="joker-drop-pulse"></div>
        <div class="joker-drop-core">${meta.svg}</div>
        <div class="joker-drop-tag">${meta.shortTag}</div>
      </div>
    `;

    const icon = L.divIcon({
      className: 'mx-joker-div-icon',
      html,
      iconSize: [48, 52],
      iconAnchor: [24, 24]
    });

    const marker = L.marker([drop.lat, drop.lng], { icon, zIndexOffset: 430 })
      .addTo(this.gameMap)
      .bindPopup(
        `<strong>Joker-Drop: ${meta.title}</strong><br><span style="font-size:12px;">Laufe auf ca. 28m heran zum Einsammeln!</span>`
      );

    this.jokerDropMarkers.set(drop.id, marker);
  }

  private evaluateJokerCollection(lat: number, lng: number, accuracy?: number) {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;

    let changed = false;
    const scaling = this.getJokerScaling();

    // 1. Check nearby collectible Joker supply drops
    const pickupRadius = Math.max(this.JOKER_COLLECT_RADIUS_METERS, Math.min(accuracy || 20, 35));
    const remainingDrops: JokerDrop[] = [];

    for (const drop of this.jokerDrops) {
      const dist = this.calculateDistance(lat, lng, drop.lat, drop.lng);
      if (dist <= pickupRadius) {
        if (this.getTotalJokerCount() >= this.MAX_JOKER_INVENTORY) {
          remainingDrops.push(drop);
          const now = Date.now();
          if (now - this.lastInventoryFullToastTime > 10000) {
            this.lastInventoryFullToastTime = now;
            this.showToast(`Joker-Inventar voll (${this.MAX_JOKER_INVENTORY}/${this.MAX_JOKER_INVENTORY}) — erst einen einsetzen!`);
          }
        } else {
          this.jokerInventory[drop.type]++;
          const marker = this.jokerDropMarkers.get(drop.id);
          if (marker) {
            marker.remove();
            this.jokerDropMarkers.delete(drop.id);
          }
          const meta = this.getJokerMeta(drop.type);
          this.audio.playJokerCollectSound();
          this.showToast(`Joker eingesammelt: ${meta.title}!`);
          changed = true;
        }
      } else {
        remainingDrops.push(drop);
      }
    }
    this.jokerDrops = remainingDrops;

    if (this.jokerDrops.length < scaling.maxDrops) {
      this.scheduleJokerDropAttempt();
    }

    // 2. Track walking distance toward radius-scaled random Joker bonus
    const stepTarget = scaling.walkStepMeters;
    if (this.lastJokerTrackLat === null || this.lastJokerTrackLng === null) {
      this.lastJokerTrackLat = lat;
      this.lastJokerTrackLng = lng;
      changed = true;
    } else {
      const stepDist = this.calculateDistance(this.lastJokerTrackLat, this.lastJokerTrackLng, lat, lng);
      const isValidStep = stepDist >= 8 && (this.simulationMode || stepDist <= 250);
      if (isValidStep) {
        this.lastJokerTrackLat = lat;
        this.lastJokerTrackLng = lng;
        this.jokerDistanceProgress += stepDist;
        changed = true;

        while (this.jokerDistanceProgress >= stepTarget) {
          this.jokerDistanceProgress -= stepTarget;
          if (this.getTotalJokerCount() < this.MAX_JOKER_INVENTORY) {
            const types: JokerType[] = ['BLACKOUT', 'DECOY', 'JAMMER', 'DELAY'];
            const reward = types[Math.floor(Math.random() * types.length)];
            this.jokerInventory[reward]++;
            const meta = this.getJokerMeta(reward);
            this.audio.playJokerCollectSound();
            this.showToast(`${stepTarget}m Lauf-Bonus: Joker „${meta.title}“ erhalten!`);
          } else {
            this.showToast(`${stepTarget}m erreicht — Joker-Inventar ist voll (${this.MAX_JOKER_INVENTORY}/${this.MAX_JOKER_INVENTORY}).`);
          }
        }
      }
    }

    if (changed) {
      this.saveJokerState();
    }
  }

  public useJoker(type: JokerType) {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'MISTER_X' || this.settings.jokersEnabled === false) return;
    if (this.jokerInventory[type] <= 0) {
      this.showToast(`Kein Joker dieses Typs im Inventar — sammle Drops oder laufe ${this.jokerWalkStepMeters}m!`);
      return;
    }

    switch (type) {
      case 'DELAY':
        this.activateDelayJoker();
        break;
      case 'BLACKOUT':
        this.activateBlackoutJoker();
        break;
      case 'DECOY':
        this.startDecoyPlacement();
        break;
      case 'JAMMER':
        this.activateJammerJoker();
        break;
    }
  }

  private activateDelayJoker() {
    this.jokerInventory.DELAY--;
    this.jokersUsedCount++;
    const newNextPing = Math.max(this.nextPingTimestamp, Date.now()) + this.DELAY_BONUS_SECONDS * 1000;
    this.nextPingTimestamp = newNextPing;
    this.updatePingCountdown();
    this.jokerDrawerOpen = false;
    this.saveJokerState();

    this.network.publishEvent({
      type: 'JOKER_ACTIVATE',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        jokerType: 'DELAY',
        nextPingTimestamp: newNextPing
      }
    });

    this.audio.playJokerActivateSound();
    this.showToast(`Zeit-Aufschub aktiv: Nächster Ping +${this.DELAY_BONUS_SECONDS}s verzögert!`);
  }

  private activateBlackoutJoker() {
    if (this.armedPingJoker !== null) {
      this.showToast(
        this.armedPingJoker === 'BLACKOUT'
          ? 'Blackout ist für den nächsten Ping bereits scharf!'
          : 'Phantom-Ping ist für den nächsten Ping bereits scharf!'
      );
      return;
    }

    this.jokerInventory.BLACKOUT--;
    this.jokersUsedCount++;
    this.armedPingJoker = 'BLACKOUT';
    this.jokerDrawerOpen = false;
    this.saveJokerState();

    if (this.isHost) {
      this.hostPendingPingOverride = { type: 'BLACKOUT' };
    }

    this.network.publishEvent({
      type: 'JOKER_ACTIVATE',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: { jokerType: 'BLACKOUT' }
    });

    this.audio.playJokerActivateSound();
    this.showToast('Blackout scharf: Der nächste Radar-Ping entfällt komplett!');
  }

  private startDecoyPlacement() {
    if (this.armedPingJoker !== null) {
      this.showToast(
        this.armedPingJoker === 'DECOY'
          ? 'Phantom-Ping ist für den nächsten Ping bereits scharf!'
          : 'Blackout ist für den nächsten Ping bereits scharf!'
      );
      return;
    }
    this.pickingDecoyLocation = true;
    this.jokerDrawerOpen = false;
    this.showToast('Tippe auf die Karte, wo der falsche Ping erscheinen soll!');
  }

  public cancelDecoyPlacement() {
    this.pickingDecoyLocation = false;
  }

  public placeRandomDecoy() {
    if (this.myRole !== 'MISTER_X' || !this.pickingDecoyLocation) return;
    const baseLat = this.currentLat || this.settings.centerLat;
    const baseLng = this.currentLng || this.settings.centerLng;
    const radius = Math.max(120, this.settings.radiusMeters || 800);
    const cosLat = Math.max(0.2, Math.cos((this.settings.centerLat * Math.PI) / 180));

    // Pick a spot ~180-320m away inside the zone
    let targetLat = this.settings.centerLat;
    let targetLng = this.settings.centerLng;
    for (let i = 0; i < 12; i++) {
      const dist = Math.min(radius * 0.5, 180 + Math.random() * 160);
      const angle = Math.random() * Math.PI * 2;
      const candLat = baseLat + (dist * Math.cos(angle)) / 111320;
      const candLng = baseLng + (dist * Math.sin(angle)) / (111320 * cosLat);
      if (this.calculateDistance(this.settings.centerLat, this.settings.centerLng, candLat, candLng) <= radius * 0.92) {
        targetLat = candLat;
        targetLng = candLng;
        break;
      }
    }

    this.confirmDecoyLocation(targetLat, targetLng);
  }

  public confirmDecoyLocation(lat: number, lng: number) {
    if (this.myRole !== 'MISTER_X' || this.jokerInventory.DECOY <= 0) {
      this.pickingDecoyLocation = false;
      return;
    }

    const distFromCenter = this.calculateDistance(lat, lng, this.settings.centerLat, this.settings.centerLng);
    if (distFromCenter > this.settings.radiusMeters * 1.02) {
      this.showToast('Bitte Köder innerhalb der blauen Spielzone setzen!');
      return;
    }

    this.jokerInventory.DECOY--;
    this.jokersUsedCount++;
    this.pickingDecoyLocation = false;
    this.armedPingJoker = 'DECOY';
    this.armedDecoyCoords = { lat, lng };
    this.renderArmedDecoyMarker(lat, lng);
    this.saveJokerState();

    if (this.isHost) {
      this.hostPendingPingOverride = { type: 'DECOY', lat, lng };
    }

    this.network.publishEvent({
      type: 'JOKER_ACTIVATE',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        jokerType: 'DECOY',
        lat,
        lng
      }
    });

    this.audio.playJokerActivateSound();
    this.showToast('Phantom-Ping scharf! Nächste Ortung zeigt auf deinen Köder.');
  }

  private renderArmedDecoyMarker(lat: number, lng: number) {
    if (!this.gameMap || this.myRole !== 'MISTER_X') return;
    this.removeArmedDecoyMarker();

    const html = `
      <div class="joker-decoy-ghost">
        <div class="joker-decoy-ring"></div>
        <div class="joker-decoy-core">KÖDER</div>
      </div>
    `;
    const icon = L.divIcon({
      className: 'mx-joker-div-icon',
      html,
      iconSize: [52, 52],
      iconAnchor: [26, 26]
    });

    this.armedDecoyMarker = L.marker([lat, lng], { icon, zIndexOffset: 440 })
      .addTo(this.gameMap)
      .bindPopup('<strong>Phantom-Ping (Köder)</strong><br>Wird beim nächsten Ping an die Detektive gesendet.');
  }

  private removeArmedDecoyMarker() {
    if (this.armedDecoyMarker) {
      this.armedDecoyMarker.remove();
      this.armedDecoyMarker = null;
    }
  }

  private activateJammerJoker() {
    if (this.isJammerActive()) {
      this.showToast(`Störsender läuft bereits (${this.jammerRemainingSeconds}s)!`);
      return;
    }

    this.jokerInventory.JAMMER--;
    this.jokersUsedCount++;
    const until = Date.now() + this.JAMMER_DURATION_SECONDS * 1000;
    this.jokerDrawerOpen = false;
    this.applyJammer(until, true);
    this.saveJokerState();

    this.network.publishEvent({
      type: 'JOKER_ACTIVATE',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        jokerType: 'JAMMER',
        jammerUntil: until
      }
    });

    this.audio.playJokerActivateSound();
    this.showToast(`Störsender aktiv: Detektiv-Teamradar für ${this.JAMMER_DURATION_SECONDS}s gestört!`);
  }

  private getJokerStorageKey(): string {
    return `mx_joker_state_${this.roomCode || 'default'}`;
  }

  private saveJokerState() {
    if (!this.roomCode || this.myRole !== 'MISTER_X') return;
    try {
      localStorage.setItem(
        this.getJokerStorageKey(),
        JSON.stringify({
          jokerInventory: this.jokerInventory,
          jokerDrops: this.jokerDrops,
          jokerDistanceProgress: this.jokerDistanceProgress,
          armedPingJoker: this.armedPingJoker,
          armedDecoyCoords: this.armedDecoyCoords
        })
      );
    } catch (e) {}
  }

  private restoreJokerState(): boolean {
    if (!this.roomCode || this.myRole !== 'MISTER_X') return false;
    try {
      const raw = localStorage.getItem(this.getJokerStorageKey());
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (data.jokerInventory) {
        this.jokerInventory = {
          BLACKOUT: data.jokerInventory.BLACKOUT || 0,
          DECOY: data.jokerInventory.DECOY || 0,
          JAMMER: data.jokerInventory.JAMMER || 0,
          DELAY: data.jokerInventory.DELAY || 0
        };
      }
      if (Array.isArray(data.jokerDrops)) {
        this.jokerDrops = data.jokerDrops;
      }
      this.jokerDistanceProgress = data.jokerDistanceProgress || 0;
      this.armedPingJoker = data.armedPingJoker || null;
      this.armedDecoyCoords = data.armedDecoyCoords || null;
      return true;
    } catch (e) {
      return false;
    }
  }

  private resetJokerState(clearSaved = true) {
    this.jokerRespawnTimers.forEach(t => clearTimeout(t));
    this.jokerRespawnTimers = [];
    this.clearJokerDropMarkers();
    this.removeArmedDecoyMarker();
    this.jokerDrops = [];
    this.jokerInventory = {
      BLACKOUT: 0,
      DECOY: 0,
      JAMMER: 0,
      DELAY: 0
    };
    this.jokerDistanceProgress = 0;
    this.lastJokerTrackLat = null;
    this.lastJokerTrackLng = null;
    this.armedPingJoker = null;
    this.armedDecoyCoords = null;
    this.pickingDecoyLocation = false;
    this.jokerDrawerOpen = false;
    this.hostPendingPingOverride = null;
    this.jammerActiveUntil = 0;
    this.jammerRemainingSeconds = 0;

    if (clearSaved && this.roomCode) {
      try {
        localStorage.removeItem(this.getJokerStorageKey());
      } catch (e) {}
    }
  }

  // --- SHRINKING ZONE, SECTOR OFFSET, STATS & REPLAY ---

  private applyZoneShrink(newRadius: number) {
    this.settings.radiusMeters = newRadius;
    if (this.boundaryHaloCircle) {
      this.boundaryHaloCircle.setRadius(newRadius);
    }
    if (this.boundaryCircle) {
      this.boundaryCircle.setRadius(newRadius);
    }
    if (this.currentLat !== null && this.currentLng !== null) {
      const distFromCenter = this.calculateDistance(
        this.currentLat,
        this.currentLng,
        this.settings.centerLat,
        this.settings.centerLng
      );
      this.isOutOfBounds = distFromCenter > newRadius + 20;
    }
    this.audio.playTickSound();
    this.showToast(`ZONE SCHRUMPFT — Neuer Radius: ${this.formatRadius(newRadius)}!`);
  }

  private offsetLatLng(lat: number, lng: number, distMeters: number, angleRad: number): { lat: number; lng: number } {
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    return {
      lat: lat + (distMeters * Math.cos(angleRad)) / 111320,
      lng: lng + (distMeters * Math.sin(angleRad)) / (111320 * cosLat)
    };
  }

  private recordMisterXTrailPoint(lat: number, lng: number) {
    const pt: [number, number] = [Number(lat.toFixed(6)), Number(lng.toFixed(6))];
    const len = this.misterXTrailCoords.length;
    if (len === 0) {
      this.misterXTrailCoords.push(pt);
      return;
    }
    const prev = this.misterXTrailCoords[len - 1];
    const dist = this.calculateDistance(prev[0], prev[1], pt[0], pt[1]);
    if (dist >= 12 && (this.simulationMode || dist <= 400)) {
      this.misterXTotalDistanceMeters += dist;
      if (len < 500) {
        this.misterXTrailCoords.push(pt);
      }
    }
  }

  private buildGameStatsSummary(): GameStatsSummary {
    const durationSeconds =
      this.gameStartTimestamp > 0
        ? Math.max(1, Math.floor((Date.now() - this.gameStartTimestamp) / 1000))
        : this.roundElapsedSeconds;
    const fallbackTrail = this.pings
      .filter(p => !p.suppressed)
      .map(p => [p.lat, p.lng] as [number, number]);
    return {
      durationSeconds,
      totalPings: this.pings.length,
      misterXDistanceMeters: Math.round(this.misterXTotalDistanceMeters),
      jokersUsed: this.jokersUsedCount,
      transitUsed: this.transitTicketsUsed,
      misterXTrail: this.misterXTrailCoords.length >= 2 ? [...this.misterXTrailCoords] : fallbackTrail
    };
  }

  private mergeGameStats(incoming?: GameStatsSummary): GameStatsSummary {
    const local = this.buildGameStatsSummary();
    if (!incoming) return local;
    return {
      durationSeconds: Math.max(incoming.durationSeconds || 0, local.durationSeconds || 0),
      totalPings: Math.max(incoming.totalPings || 0, local.totalPings || 0),
      misterXDistanceMeters: Math.max(incoming.misterXDistanceMeters || 0, local.misterXDistanceMeters || 0),
      jokersUsed: Math.max(incoming.jokersUsed || 0, local.jokersUsed || 0),
      transitUsed: Math.max(incoming.transitUsed || 0, local.transitUsed || 0),
      misterXTrail:
        incoming.misterXTrail && incoming.misterXTrail.length >= local.misterXTrail.length
          ? incoming.misterXTrail
          : local.misterXTrail
    };
  }

  public toggleReplayOnMap() {
    this.viewingReplayMap = !this.viewingReplayMap;
    this.clearReplayPolylines();

    if (this.viewingReplayMap && this.gameMap) {
      const trail =
        this.gameStatsSummary?.misterXTrail && this.gameStatsSummary.misterXTrail.length >= 2
          ? this.gameStatsSummary.misterXTrail
          : this.pings.filter(p => !p.suppressed).map(p => [p.lat, p.lng] as [number, number]);

      if (trail.length >= 2) {
        this.replayPolylineHalo = L.polyline(trail, {
          color: '#09090b',
          weight: 9,
          opacity: 0.9,
          lineCap: 'round',
          lineJoin: 'round'
        }).addTo(this.gameMap);

        this.replayPolylineCore = L.polyline(trail, {
          color: '#fbbf24',
          weight: 5,
          opacity: 1,
          dashArray: '10, 6',
          lineCap: 'round',
          lineJoin: 'round'
        }).addTo(this.gameMap);

        this.gameMap.fitBounds(this.replayPolylineCore.getBounds(), { padding: [36, 36] });
      } else {
        this.showToast('Zu wenige Positionspunkte für einen Fluchtweg.');
      }
    }
  }

  private clearReplayPolylines() {
    if (this.replayPolylineHalo) {
      this.replayPolylineHalo.remove();
      this.replayPolylineHalo = null;
    }
    if (this.replayPolylineCore) {
      this.replayPolylineCore.remove();
      this.replayPolylineCore = null;
    }
  }

  public formatElapsedSeconds(totalSec: number): string {
    const s = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  // --- MISTER X ÖV-TICKETS ---

  public isTransitActive(): boolean {
    return this.transitActiveUntil > Date.now();
  }

  public getTransitTicketsRemaining(): number {
    const maxTickets = this.settings.transitTicketsMax || 0;
    return Math.max(0, maxTickets - this.transitTicketsUsed);
  }

  public useTransitTicket() {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'MISTER_X') return;
    const maxTickets = this.settings.transitTicketsMax || 0;
    if (maxTickets <= 0) return;
    if (this.transitTicketsUsed >= maxTickets) {
      this.showToast('Keine ÖV-Tickets mehr übrig!');
      return;
    }
    if (this.isTransitActive()) {
      this.showToast(`ÖV-Fahrt bereits aktiv (${this.transitRemainingSeconds}s)!`);
      return;
    }

    this.transitTicketsUsed++;
    this.transitActiveUntil = Date.now() + 90000;
    this.transitRemainingSeconds = 90;

    this.network.publishEvent({
      type: 'TRANSIT_USED',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      payload: {
        used: this.transitTicketsUsed,
        max: maxTickets
      }
    });

    this.audio.playJokerActivateSound();
    this.showToast(`ÖV-Ticket aktiviert (${this.transitTicketsUsed}/${maxTickets}) — Detektive gewarnt!`);
  }

  // --- DETECTIVE QUICK-RADIO (Detective-only over /tactics!) ---

  public toggleRadioPopover() {
    if (this.myRole !== 'DETECTIVE' || this.gameStatus !== 'PLAYING') return;
    this.showRadioPopover = !this.showRadioPopover;
    if (this.showRadioPopover) {
      this.showPingHistory = false;
      this.showPlayerListDrawer = false;
      this.showMapStylePicker = false;
      this.detectiveGadgetDrawerOpen = false;
      this.closeTacticalBar();
    }
  }

  public sendDetectiveRadio(text: string) {
    if (this.myRole !== 'DETECTIVE' || this.gameStatus !== 'PLAYING' || !text.trim()) return;
    const now = Date.now();
    const rec: RadioMessageRecord = {
      id: 'r_' + now.toString(36) + '_' + Math.random().toString(36).substring(2, 5),
      senderId: this.playerId,
      senderName: this.playerName,
      text: text.trim(),
      timestamp: now
    };
    this.showRadioPopover = false;
    this.receiveDetectiveRadio(rec, true);

    this.network.publishTactical({
      action: 'RADIO',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: now,
      radioText: rec.text,
      radioId: rec.id
    });
  }

  private receiveDetectiveRadio(rec: RadioMessageRecord, isSelf = false) {
    if (this.myRole !== 'DETECTIVE') return;
    this.radioMessages = [rec, ...this.radioMessages].slice(0, 20);
    this.latestRadioBanner = rec;
    if (this.radioBannerTimer) clearTimeout(this.radioBannerTimer);
    this.radioBannerTimer = setTimeout(() => {
      this.latestRadioBanner = null;
    }, 16000);

    if (!isSelf) {
      this.audio.playTickSound();
      if ('vibrate' in navigator) {
        navigator.vibrate(120);
      }
    }
  }

  // --- DETECTIVE TEAM-GADGETS (Detective-only over /tactics!) ---

  private isDetectiveLeader(): boolean {
    if (this.myRole !== 'DETECTIVE') return false;
    const detectives = this.players
      .filter(p => p.role === 'DETECTIVE')
      .map(p => p.id)
      .sort();
    return detectives.length === 0 || detectives[0] === this.playerId;
  }

  public getTotalDetectiveGadgetCount(): number {
    return this.detectiveGadgetInventory.SCAN + this.detectiveGadgetInventory.SPEED_PING;
  }

  public toggleDetectiveGadgetDrawer() {
    if (this.myRole !== 'DETECTIVE' || this.settings.detectiveGadgetsEnabled === false) return;
    this.detectiveGadgetDrawerOpen = !this.detectiveGadgetDrawerOpen;
    if (this.detectiveGadgetDrawerOpen) {
      this.showPingHistory = false;
      this.showPlayerListDrawer = false;
      this.showMapStylePicker = false;
      this.showRadioPopover = false;
      this.closeTacticalBar();
    }
  }

  private spawnInitialDetectiveGadgetDrops() {
    if (this.myRole !== 'DETECTIVE' || this.settings.detectiveGadgetsEnabled === false) return;
    this.detectiveGadgetDrops = [];
    const types: DetectiveGadgetType[] = ['SCAN', 'SPEED_PING'];
    types.forEach(t => {
      const drop = this.createRandomDetectiveGadgetDrop(t);
      if (drop) this.detectiveGadgetDrops.push(drop);
    });
    this.renderDetectiveGadgetDrops();
    this.network.publishTactical({
      action: 'GADGET_SYNC',
      senderId: this.playerId,
      senderName: this.playerName,
      timestamp: Date.now(),
      gadgetDrops: this.detectiveGadgetDrops
    });
  }

  private scheduleDetectiveGadgetRespawn() {
    if (this.detectiveGadgetRespawnTimer) return;
    this.detectiveGadgetRespawnTimer = setTimeout(() => {
      this.detectiveGadgetRespawnTimer = null;
      if (this.gameStatus === 'PLAYING' && this.isDetectiveLeader() && this.detectiveGadgetDrops.length < 2) {
        const types: DetectiveGadgetType[] = ['SCAN', 'SPEED_PING'];
        const pick = types[Math.floor(Math.random() * types.length)];
        const drop = this.createRandomDetectiveGadgetDrop(pick);
        if (drop) {
          this.detectiveGadgetDrops.push(drop);
          this.renderDetectiveGadgetDrops();
          this.network.publishTactical({
            action: 'GADGET_SYNC',
            senderId: this.playerId,
            senderName: this.playerName,
            timestamp: Date.now(),
            gadgetDrops: this.detectiveGadgetDrops
          });
        }
      }
    }, 90000);
  }

  private createRandomDetectiveGadgetDrop(type: DetectiveGadgetType): DetectiveGadgetDrop | null {
    const radius = Math.max(120, this.settings.radiusMeters || 800);
    const cosLat = Math.max(0.2, Math.cos((this.settings.centerLat * Math.PI) / 180));
    const r = radius * (0.2 + Math.random() * 0.6);
    const theta = Math.random() * Math.PI * 2;
    const lat = this.settings.centerLat + (r * Math.cos(theta)) / 111320;
    const lng = this.settings.centerLng + (r * Math.sin(theta)) / (111320 * cosLat);
    return {
      id: 'dg_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type,
      lat,
      lng,
      spawnedAt: Date.now()
    };
  }

  private renderDetectiveGadgetDrops() {
    this.detectiveGadgetMarkers.forEach(m => m.remove());
    this.detectiveGadgetMarkers.clear();
    if (!this.gameMap || this.myRole !== 'DETECTIVE' || this.settings.detectiveGadgetsEnabled === false) return;

    this.detectiveGadgetDrops.forEach(drop => {
      const isScan = drop.type === 'SCAN';
      const label = isScan ? 'PEILUNG' : 'PING -30s';
      const title = isScan ? 'Radar-Peilung' : 'Fährten-Boost (-30s)';
      const iconSvg = isScan
        ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/></svg>'
        : '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
      const html = `
        <div class="det-gadget-marker">
          <div class="det-gadget-pulse"></div>
          <div class="det-gadget-core">${iconSvg}</div>
          <div class="det-gadget-tag">${label}</div>
        </div>
      `;
      const icon = L.divIcon({
        className: 'mx-det-gadget-icon',
        html,
        iconSize: [46, 50],
        iconAnchor: [23, 23]
      });
      const marker = L.marker([drop.lat, drop.lng], { icon, zIndexOffset: 420 })
        .addTo(this.gameMap!)
        .bindPopup(`<strong>Detektiv-Gadget: ${title}</strong><br><span style="font-size:12px;">Laufe auf ca. 28m heran!</span>`);
      this.detectiveGadgetMarkers.set(drop.id, marker);
    });
  }

  private removeDetectiveGadgetDropById(dropId: string) {
    this.detectiveGadgetDrops = this.detectiveGadgetDrops.filter(d => d.id !== dropId);
    const m = this.detectiveGadgetMarkers.get(dropId);
    if (m) {
      m.remove();
      this.detectiveGadgetMarkers.delete(dropId);
    }
  }

  private evaluateDetectiveGadgetCollection(lat: number, lng: number, accuracy?: number) {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'DETECTIVE' || this.settings.detectiveGadgetsEnabled === false) return;
    if (this.detectiveGadgetDrops.length === 0) return;

    const pickupRadius = Math.max(28, Math.min(accuracy || 20, 35));
    for (const drop of [...this.detectiveGadgetDrops]) {
      const dist = this.calculateDistance(lat, lng, drop.lat, drop.lng);
      if (dist <= pickupRadius) {
        if (this.getTotalDetectiveGadgetCount() >= this.MAX_DETECTIVE_GADGETS) {
          return;
        }
        this.detectiveGadgetInventory[drop.type]++;
        this.removeDetectiveGadgetDropById(drop.id);
        this.network.publishTactical({
          action: 'GADGET_COLLECT',
          senderId: this.playerId,
          senderName: this.playerName,
          timestamp: Date.now(),
          gadgetDropId: drop.id
        });
        if (this.isDetectiveLeader() && this.detectiveGadgetDrops.length < 2) {
          this.scheduleDetectiveGadgetRespawn();
        }
        this.audio.playJokerCollectSound();
        this.showToast(
          drop.type === 'SCAN'
            ? 'Detektiv-Gadget erhalten: Radar-Peilung!'
            : 'Detektiv-Gadget erhalten: Fährten-Boost (-30s)!'
        );
      }
    }
  }

  public useDetectiveGadget(type: DetectiveGadgetType) {
    if (this.gameStatus !== 'PLAYING' || this.myRole !== 'DETECTIVE' || this.settings.detectiveGadgetsEnabled === false) return;
    if (this.detectiveGadgetInventory[type] <= 0) {
      this.showToast('Dieses Gadget ist aktuell leer — sammle blaue Team-Drops!');
      return;
    }

    if (type === 'SCAN') {
      const misterX = this.players.find(p => p.role === 'MISTER_X');
      if (!misterX || misterX.lat === undefined || misterX.lng === undefined || this.currentLat === null || this.currentLng === null) {
        this.showToast('Noch kein GPS-Signal von Mister X für Radar-Peilung.');
        return;
      }
      this.detectiveGadgetInventory.SCAN--;
      this.detectiveGadgetDrawerOpen = false;
      const dist = this.calculateDistance(this.currentLat, this.currentLng, misterX.lat, misterX.lng);
      const dir = this.getCardinalDirection(this.currentLat, this.currentLng, misterX.lat, misterX.lng);
      const rangeText = dist <= 250 ? 'UNTER 250 m (NAH!)' : 'ÜBER 250 m';
      this.audio.playJokerActivateSound();
      this.showToast(`RADAR-PEILUNG: Mister X ist ${rangeText} — Richtung ${dir}!`);
    } else if (type === 'SPEED_PING') {
      this.detectiveGadgetInventory.SPEED_PING--;
      this.detectiveGadgetDrawerOpen = false;
      const acceleratedTs = Math.max(Date.now() + 5000, this.nextPingTimestamp - 30000);
      this.nextPingTimestamp = acceleratedTs;
      this.updatePingCountdown();
      this.network.publishEvent({
        type: 'GADGET_BOOST',
        senderId: this.playerId,
        senderName: this.playerName,
        timestamp: Date.now(),
        payload: { nextPingTimestamp: acceleratedTs }
      });
      this.audio.playJokerActivateSound();
      this.showToast('FÄHRTEN-BOOST: Nächster Ping um -30s beschleunigt!');
    }
  }

  private getCardinalDirection(lat1: number, lng1: number, lat2: number, lng2: number): string {
    const dLat = lat2 - lat1;
    const dLng = (lng2 - lng1) * Math.cos((lat1 * Math.PI) / 180);
    const angle = (Math.atan2(dLng, dLat) * 180) / Math.PI;
    const deg = (angle + 360) % 360;
    const dirs = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(deg / 45) % 8];
  }

  private resetRoundExtrasState() {
    this.gameStartTimestamp = 0;
    this.gameEndsAtTimestamp = 0;
    this.roundRemainingSeconds = 0;
    this.roundElapsedSeconds = 0;
    this.misterXTrailCoords = [];
    this.misterXTotalDistanceMeters = 0;
    this.jokersUsedCount = 0;
    this.transitTicketsUsed = 0;
    this.transitActiveUntil = 0;
    this.transitRemainingSeconds = 0;
    this.gameStatsSummary = null;
    this.viewingReplayMap = false;
    this.clearReplayPolylines();
    this.pingSectorCircles.forEach(c => c.remove());
    this.pingSectorCircles = [];

    this.radioMessages = [];
    this.latestRadioBanner = null;
    this.showRadioPopover = false;
    if (this.radioBannerTimer) {
      clearTimeout(this.radioBannerTimer);
      this.radioBannerTimer = null;
    }

    if (this.detectiveGadgetRespawnTimer) {
      clearTimeout(this.detectiveGadgetRespawnTimer);
      this.detectiveGadgetRespawnTimer = null;
    }
    this.detectiveGadgetDrops = [];
    this.detectiveGadgetMarkers.forEach(m => m.remove());
    this.detectiveGadgetMarkers.clear();
    this.detectiveGadgetInventory = { SCAN: 0, SPEED_PING: 0 };
    this.detectiveGadgetDrawerOpen = false;
  }
}
