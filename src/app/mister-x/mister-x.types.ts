export type Role = 'MISTER_X' | 'DETECTIVE' | 'UNASSIGNED';

export type GameStatus = 'LOBBY' | 'PLAYING' | 'CAUGHT' | 'ESCAPED' | 'ENDED';

export type MapStyle = 'SWISSTOPO_COLOR' | 'SWISSTOPO_GREY' | 'SWISSTOPO_AERIAL' | 'OSM';

export type JokerType = 'BLACKOUT' | 'DECOY' | 'JAMMER' | 'DELAY';

export interface JokerDrop {
  id: string;
  type: JokerType;
  lat: number;
  lng: number;
  spawnedAt: number;
}

export type DetectiveGadgetType = 'SCAN' | 'SPEED_PING';

export interface DetectiveGadgetDrop {
  id: string;
  type: DetectiveGadgetType;
  lat: number;
  lng: number;
  spawnedAt: number;
}

export interface RadioMessageRecord {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
}

export type TacticalTool =
  | 'NONE'
  | 'GOING'
  | 'PING'
  | 'ARROW'
  | 'LINE'
  | 'ZONE'
  | 'SIGHTING'
  | 'SUSPECT'
  | 'BLOCK';

export type TacticalAnnotationType =
  | 'GOING'
  | 'PING'
  | 'ARROW'
  | 'LINE'
  | 'ZONE'
  | 'SIGHTING'
  | 'SUSPECT'
  | 'BLOCK';

export interface TacticalAnnotation {
  id: string;
  type: TacticalAnnotationType;
  authorId: string;
  authorName: string;
  timestamp: number;
  points?: [number, number][];
  lat?: number;
  lng?: number;
  originLat?: number;
  originLng?: number;
  radiusMeters?: number;
}

export interface TacticalEventMessage {
  action: 'ADD' | 'REMOVE' | 'CLEAR_ALL' | 'REQUEST_SYNC' | 'SYNC' | 'RADIO' | 'GADGET_SYNC' | 'GADGET_COLLECT';
  senderId: string;
  senderName: string;
  timestamp: number;
  annotation?: TacticalAnnotation;
  annotationId?: string;
  annotations?: TacticalAnnotation[];
  radioText?: string;
  radioId?: string;
  gadgetDrops?: DetectiveGadgetDrop[];
  gadgetDropId?: string;
}

export interface Player {
  id: string;
  name: string;
  isHost: boolean;
  role: Role;
  lat?: number;
  lng?: number;
  accuracy?: number;
  heading?: number;
  lastUpdated?: number;
  isOutOfBounds?: boolean;
}

export interface GameSettings {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  pingIntervalSeconds: number; // e.g. 180 (3 min)
  catchRadiusMeters: number; // e.g. 10m
  misterXPlayerId?: string; // empty means random
  gameDurationMinutes: number; // 0 = unlimited until caught
  jokersEnabled?: boolean; // default true
  isTestLobby?: boolean; // true only when created as Test-Lobby (enables GPS simulator)
  shrinkingZoneEnabled?: boolean; // shrinks zone radius on pings after ping #2
  pingMode?: 'EXACT' | 'SECTOR'; // SECTOR alternates exact & approximate sector pings
  transitTicketsMax?: number; // 0 = foot only; >0 = allowed public transit uses
  detectiveGadgetsEnabled?: boolean; // default true
}

export interface PingRecord {
  pingNumber: number;
  timestamp: number;
  lat: number;
  lng: number;
  accuracy?: number;
  address?: string;
  suppressed?: boolean;
  sectorRadiusMeters?: number;
  zoneRadiusMeters?: number;
}

export interface GameStatsSummary {
  durationSeconds: number;
  totalPings: number;
  misterXDistanceMeters: number;
  jokersUsed: number;
  transitUsed: number;
  misterXTrail: [number, number][];
}

export interface GameEventMessage {
  type:
    | 'JOIN'
    | 'LEAVE'
    | 'SYNC_STATE'
    | 'SETTINGS'
    | 'START_GAME'
    | 'POS'
    | 'PING'
    | 'CATCH'
    | 'END_GAME'
    | 'MESSAGE'
    | 'REQUEST_SYNC'
    | 'JOKER_ACTIVATE'
    | 'TRANSIT_USED'
    | 'GADGET_BOOST';
  senderId: string;
  senderName: string;
  timestamp: number;
  payload: any;
}
