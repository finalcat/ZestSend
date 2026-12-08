export type ConnectionState = "pending" | "checking" | "ready" | "active" | "error";

export type ConnectionStep = {
  channels?: number;
  detail: string;
  latency?: number;
  state: ConnectionState;
  transferred?: {
    received: number;
    sent: number;
  };
};

export type ConnectionProgress = {
  dataChannel: ConnectionStep;
  p2p: ConnectionStep;
  resource: ConnectionStep;
  stun: ConnectionStep;
  turn: ConnectionStep;
  websocket: ConnectionStep;
};

export type ConnectionRoute = "direct" | "relay";

export type WebRTCTransportDiagnostics = {
  availableOutgoingBitrate: number | null;
  bufferedAmount: Record<DataChannelName, number | null>;
  bytesReceived: number | null;
  bytesSent: number | null;
  currentRoundTripTime: number | null;
  localCandidateType: string | null;
  localProtocol: string | null;
  packetsRetransmitted: number | null;
  packetsDiscardedOnSend: number | null;
  remoteCandidateType: string | null;
  remoteProtocol: string | null;
  relayProtocol: string | null;
  sctpCongestionWindow: number | null;
  sctpReceiverWindow: number | null;
  sctpSmoothedRoundTripTime: number | null;
  sctpState: string | null;
};

import type { FileTransferManager, FileTransferSnapshot } from "./file-transfer";
import { MediaTransport, type MediaSlotControlMessage } from "./media-transport";
import { isSharedPlaybackMessage, type SharedPlaybackMessage } from "./shared-playback";
import {
  CHAT_MESSAGE_MAX_BYTES,
  CHAT_TEXT_MAX_LENGTH,
  isChatCapabilitiesMessage,
  isChatFileCapabilitiesMessage,
  isChatReplyCapabilitiesMessage,
  isInteractiveMessage,
  isRichChatMessage,
  type ChatCapabilitiesMessage,
  type ChatFileCapabilitiesMessage,
  type ChatFileSupport,
  type ChatReplyCapabilitiesMessage,
  type ChatReplySupport,
  type ChatImageSupport,
  type InteractiveMessage,
  type RichChatMessage,
} from "../../shared/chat-protocol";
export type { ChatReplySupport, ChatImageSupport, InteractiveMessage, RichChatMessage } from "../../shared/chat-protocol";
import { ROOM_CALENDAR_ROOM_ID, type CalendarClientMessage, type CalendarServerMessage } from "../../shared/room-calendar-protocol";
import {
  ROOM_DISCONNECTED_LEASE_MS,
  SIGNALING_HEARTBEAT_CAPABILITY,
  SIGNALING_HEARTBEAT_INTERVAL_MS,
  SIGNALING_HEARTBEAT_REQUEST,
  SIGNALING_HEARTBEAT_RESPONSE,
  type SignalingHeartbeatProtocol,
} from "../../shared/signaling-protocol";

type SignalMessage = {
  epoch?: number;
  fromSlotId?: string;
  peerSessionId?: string;
  payload?: {
    candidate?: RTCIceCandidateInit;
    description?: RTCSessionDescriptionInit;
  };
  type: "signal";
};

export type P2PSessionState = "waiting" | "negotiating" | "connected" | "recovering" | "disconnected";
export type SignalingSessionState = "connecting" | "connected" | "reconnecting" | "unavailable" | "closed";
export type RoomSeatState = "unassigned" | "confirmed" | "grace" | "verification-required" | "expired" | "replaced";
export type RemoteSeatState = "unknown" | "present" | "grace" | "expired";

export type SessionStatus = {
  detail?: string;
  p2pState: P2PSessionState;
  remoteSeatState: RemoteSeatState;
  retryAfterMs?: number;
  seatState: RoomSeatState;
  signalingState: SignalingSessionState;
  state: "connecting" | "connected" | "reconnecting" | "reserved" | "closed";
};

type SessionStatusUpdate = Omit<SessionStatus, "p2pState" | "remoteSeatState" | "seatState" | "signalingState">
  & Partial<Pick<SessionStatus, "p2pState" | "remoteSeatState" | "seatState" | "signalingState">>;

type DataChannelPingMessage = {
  id: string;
  type: "zestsend-ping" | "zestsend-pong";
};

type ChatReceiptStatus = "received" | "read";

type ChatReceiptMessage = {
  id: string;
  type: "chat-received" | "chat-read";
};

type ChatTypingMessage = {
  type: "chat-typing";
};

type DataChannelControlMessage = DataChannelPingMessage | ChatReceiptMessage | ChatTypingMessage | ChatCapabilitiesMessage | ChatReplyCapabilitiesMessage | ChatFileCapabilitiesMessage | MediaSlotControlMessage | SharedPlaybackMessage;

type DataChannelName = "bulk" | "collaboration" | "control" | "interactive";

const DATA_CHANNEL_NAMES: DataChannelName[] = ["control", "interactive", "bulk", "collaboration"];
const DATA_CHANNEL_COUNT = DATA_CHANNEL_NAMES.length;
const textEncoder = new TextEncoder();

function isDataChannelName(label: string): label is DataChannelName {
  return DATA_CHANNEL_NAMES.includes(label as DataChannelName);
}

function dataSize(data: unknown): number {
  if (typeof data === "string") return textEncoder.encode(data).byteLength;
  if (data instanceof Blob) return data.size;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

type ServerMessage =
  | {
      calendarAvailable?: true;
      calendarHasUpcomingMarks?: boolean;
      epoch?: number;
      isInitiator: boolean;
      offererSlotId?: string;
      peerCount: number;
      peerId?: string;
      peerSessionId?: string;
      resumed?: boolean;
      resumeToken?: string;
      slotId?: string;
      heartbeatProtocol?: SignalingHeartbeatProtocol;
      type: "welcome";
    }
  | { epoch?: number; offererSlotId?: string; peerId?: string; peerSessionId?: string; slotId?: string; type: "peer-ready" }
  | {
      epoch?: number;
      offererSlotId?: string;
      peerId?: string;
      peerSessionId?: string;
      peers?: Array<{ peerSessionId?: string; slotId?: string }>;
      slotId?: string;
      type: "negotiate";
    }
  | { epoch?: number; offererSlotId?: string; peerId?: string; peerSessionId?: string; slotId?: string; type: "peer-disconnected" | "peer-reconnected" | "replaced" }
  | { epoch?: number; peerId?: string; peerSessionId?: string; reason?: "explicit-leave" | "lease-expired"; slotId?: string; type: "peer-left" }
  | SignalMessage
  | { code?: "room-full" | "room-reserved" | "resume-invalid"; message: string; retryAfterMs?: number; type: "error" }
  | { type: "left" }
  | { type: "pong" }
  | CalendarServerMessage;

type TurnResponse = { error?: string; iceServers?: RTCIceServer[] };
type CloudflareIceResponse = TurnResponse & { latency: number };

type StunCandidate = {
  provider: string;
  server: RTCIceServer;
};

const PUBLIC_STUN_CANDIDATES: StunCandidate[] = [
  { provider: "google", server: { urls: "stun:stun.l.google.com:19302" } },
  { provider: "google", server: { urls: "stun:stun1.l.google.com:19302" } },
  { provider: "google", server: { urls: "stun:stun2.l.google.com:19302" } },
  { provider: "google", server: { urls: "stun:stun3.l.google.com:19302" } },
  { provider: "google", server: { urls: "stun:stun4.l.google.com:19302" } },
  { provider: "nextcloud", server: { urls: "stun:stun.nextcloud.com:443" } },
  { provider: "antisip", server: { urls: "stun:stun.antisip.com:3478" } },
  { provider: "freeswitch", server: { urls: "stun:stun.freeswitch.org:3478" } },
  { provider: "metered", server: { urls: "stun:stun.relay.metered.ca:80" } },
];

type IceProbeResult = { latency: number; provider?: string; server: RTCIceServer } | null;

export type IceDiagnosticEntry = {
  detail?: string;
  kind: "stun" | "turn";
  latency?: number;
  provider: string;
  selected: boolean;
  state: "ready" | "error";
  url: string;
};

export type IcePreparationResult = {
  completedAt: number;
  diagnostics: IceDiagnosticEntry[];
  duration: number;
  resource: ConnectionStep;
  servers: RTCIceServer[];
  stun: IceProbeResult;
  turn: IceProbeResult;
  turnError?: string;
};

type IceConnectionPreparationResult = {
  servers: RTCIceServer[];
};

type IcePreparationStep = "resource" | "stun" | "turn";
type IcePreparationListener = (step: IcePreparationStep, status: ConnectionStep) => void;

const pendingStep = (detail: string): ConnectionStep => ({ state: "pending", detail });

const initialProgress = (): ConnectionProgress => ({
  websocket: pendingStep("Waiting for signaling socket"),
  resource: pendingStep("Waiting to request Cloudflare resources"),
  stun: pendingStep("Checking STUN server"),
  turn: pendingStep("Checking TURN server"),
  p2p: pendingStep("Waiting for the other participant to join the room"),
  dataChannel: { channels: 0, ...pendingStep("Waiting for data channel"), transferred: { received: 0, sent: 0 } },
});

function websocketUrl(roomId: string): string {
  const url = new URL(`/api/rooms/${roomId}/ws`, window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function asCandidate(candidate: RTCIceCandidate): RTCIceCandidateInit {
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment,
  };
}

function iceServerUrl(server: RTCIceServer): string {
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls[0] ?? "Unknown ICE server";
}

async function probeIceServer(
  server: RTCIceServer,
  candidateType: "srflx" | "relay",
  timeoutMs = 4_500,
  provider?: string,
): Promise<{ latency: number; provider?: string; server: RTCIceServer } | null> {
  const startedAt = performance.now();
  const peer = new RTCPeerConnection({ iceServers: [server] });
  peer.createDataChannel("probe");

  try {
    const discovered = await new Promise<boolean>(async (resolve) => {
      const timeout = window.setTimeout(() => resolve(false), timeoutMs);
      peer.onicecandidate = ({ candidate }) => {
        if (candidate?.candidate.includes(` typ ${candidateType} `)) {
          window.clearTimeout(timeout);
          resolve(true);
        }
      };
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === "complete") {
          window.clearTimeout(timeout);
          resolve(false);
        }
      };
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
    });

    return discovered ? { server, provider, latency: Math.round(performance.now() - startedAt) } : null;
  } catch {
    return null;
  } finally {
    peer.close();
  }
}

let icePreparationPromise: Promise<IcePreparationResult> | null = null;
let iceConnectionPreparationPromise: Promise<IceConnectionPreparationResult> | null = null;
let resolveIceConnectionPreparation: ((result: IceConnectionPreparationResult) => void) | null = null;
let icePreparationSnapshot: Pick<ConnectionProgress, IcePreparationStep> = {
  resource: pendingStep("Waiting to request Cloudflare resources"),
  stun: pendingStep("Checking STUN server"),
  turn: pendingStep("Checking TURN server"),
};
const icePreparationListeners = new Set<IcePreparationListener>();

function updateIcePreparation(step: IcePreparationStep, status: ConnectionStep): void {
  icePreparationSnapshot = { ...icePreparationSnapshot, [step]: status };
  for (const listener of icePreparationListeners) listener(step, status);
}

function notifyIcePreparation(listener: IcePreparationListener): void {
  listener("resource", icePreparationSnapshot.resource);
  listener("stun", icePreparationSnapshot.stun);
  listener("turn", icePreparationSnapshot.turn);
}

async function fetchCloudflareIceServers(): Promise<CloudflareIceResponse> {
  const startedAt = performance.now();
  try {
    const response = await fetch("/api/turn/credentials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: 3_600 }),
    });
    const body = (await response.json().catch(() => ({}))) as TurnResponse;
    const latency = Math.round(performance.now() - startedAt);
    return response.ok
      ? { ...body, latency }
      : { iceServers: [], error: body.error ?? "TURN credentials could not be generated.", latency };
  } catch {
    return { iceServers: [], error: "TURN credentials could not be generated.", latency: Math.round(performance.now() - startedAt) };
  }
}

/**
 * Fetches Cloudflare's short-lived ICE credentials once, then concurrently
 * measures Cloudflare and public STUN candidates plus Cloudflare TURN.
 */
export function prepareIceServers(listener?: IcePreparationListener): Promise<IcePreparationResult> {
  if (listener) {
    icePreparationListeners.add(listener);
    notifyIcePreparation(listener);
  }

  if (!icePreparationPromise) {
    iceConnectionPreparationPromise = new Promise<IceConnectionPreparationResult>((resolve) => {
      resolveIceConnectionPreparation = resolve;
    });
    icePreparationPromise = (async () => {
      const preparationStartedAt = performance.now();
      updateIcePreparation("resource", { state: "checking", detail: "Requesting Cloudflare ICE resources" });

      const response = await fetchCloudflareIceServers();
      if (response.error) {
        updateIcePreparation("resource", {
          state: "error",
          detail: response.error === "TURN credentials are not configured."
            ? "TURN extension not configured on server"
            : response.error,
          latency: response.latency,
        });
      } else {
        updateIcePreparation("resource", {
          state: "ready",
          detail: "ICE resources issued by server",
          latency: response.latency,
        });
      }

      const candidates = response.iceServers ?? [];
      const cloudflareStunCandidates = candidates.filter((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some((url) => url.startsWith("stun:"));
      });
      const stunCandidates: StunCandidate[] = [
        ...cloudflareStunCandidates.map((server) => ({ provider: "cloudflare", server })),
        ...PUBLIC_STUN_CANDIDATES,
      ];
      const turnCandidates = candidates.filter((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some((url) => url.startsWith("turn:") || url.startsWith("turns:"));
      });

      updateIcePreparation("stun", { state: "checking", detail: "Testing STUN server" });
      updateIcePreparation("turn", { state: "checking", detail: "Testing TURN server" });

      const readyStunServers: NonNullable<IceProbeResult>[] = [];
      let completedStunProbes = 0;
      let connectionPreparationResolved = false;
      const resolveConnectionPreparation = () => {
        if (connectionPreparationResolved) return;
        connectionPreparationResolved = true;
        const connectionStunServers = [...readyStunServers].sort((a, b) => a.latency - b.latency);
        const primaryStunServer = connectionStunServers[0] ?? null;
        updateIcePreparation(
          "stun",
          primaryStunServer
            ? { state: "ready", detail: "Available STUN server detected", latency: primaryStunServer.latency }
            : { state: "error", detail: "STUN server unavailable" },
        );
        resolveIceConnectionPreparation?.({
          // TURN credentials are usable immediately; its diagnostic probe continues in the background.
          servers: [...connectionStunServers.map(({ server }) => server), ...turnCandidates],
        });
        resolveIceConnectionPreparation = null;
      };
      const stunProbePromises = stunCandidates.map(({ provider, server }) => probeIceServer(server, "srflx", 4_500, provider));
      const observedStunProbes = stunProbePromises.map((probe, index) => probe.then((result) => {
        completedStunProbes += 1;
        if (result && !readyStunServers.some((entry) => entry.provider === result.provider) && readyStunServers.length < 3) {
          readyStunServers.push(result);
        }
        if (readyStunServers.length === 3 || completedStunProbes === stunCandidates.length) {
          resolveConnectionPreparation();
        }
        return result;
      }));

      if (stunCandidates.length === 0) resolveConnectionPreparation();

      const [stunResults, turnResults] = await Promise.all([
        Promise.all(observedStunProbes),
        Promise.all(turnCandidates.map((server) => probeIceServer(server, "relay"))),
      ]);
      const successfulByLatency = (results: IceProbeResult[]) =>
        results
          .filter((result): result is NonNullable<IceProbeResult> => result !== null)
          .sort((a, b) => a.latency - b.latency);
      const fastestStunServers = successfulByLatency(stunResults).reduce<NonNullable<IceProbeResult>[]>(
        (selected, result) => {
          if (selected.length >= 3 || selected.some((entry) => entry.provider === result.provider)) return selected;
          selected.push(result);
          return selected;
        },
        [],
      );
      const selectedStunServers = readyStunServers.sort((a, b) => a.latency - b.latency);
      const stun = selectedStunServers[0] ?? fastestStunServers[0] ?? null;
      const turn = successfulByLatency(turnResults)[0] ?? null;
      const selectedStunServerSet = new Set(selectedStunServers.map(({ server }) => server));
      const diagnostics: IceDiagnosticEntry[] = [
        ...stunResults.map((result, index) => {
          const candidate = stunCandidates[index];
          return result
            ? {
                kind: "stun" as const,
                latency: result.latency,
                provider: candidate.provider,
                selected: selectedStunServerSet.has(result.server),
                state: "ready" as const,
                url: iceServerUrl(result.server),
              }
            : {
                kind: "stun" as const,
                provider: candidate.provider,
                selected: false,
                state: "error" as const,
                url: iceServerUrl(candidate.server),
              };
        }),
        ...turnResults.map((result, index) => {
          const server = turnCandidates[index];
          return result
            ? {
                kind: "turn" as const,
                latency: result.latency,
                provider: "cloudflare",
                selected: result === turn,
                state: "ready" as const,
                url: iceServerUrl(result.server),
              }
            : {
                kind: "turn" as const,
                provider: "cloudflare",
                selected: false,
                state: "error" as const,
                url: iceServerUrl(server),
              };
        }),
      ];

      if (turnCandidates.length === 0) {
        diagnostics.push({
          kind: "turn",
          provider: "cloudflare",
          selected: false,
          state: "error",
          url: "Cloudflare TURN",
        });
      }

      updateIcePreparation(
        "stun",
        stun
          ? { state: "ready", detail: "Available STUN server detected", latency: stun.latency }
          : { state: "error", detail: "STUN server unavailable" },
      );
      updateIcePreparation(
        "turn",
        turn
          ? { state: "ready", detail: "Available TURN server detected", latency: turn.latency }
          : {
              state: "error",
              detail: response.error === "TURN credentials are not configured."
                ? "TURN credentials are not configured."
                : "TURN server unavailable",
            },
      );

      return {
        completedAt: Date.now(),
        diagnostics,
        duration: Math.round(performance.now() - preparationStartedAt),
        resource: icePreparationSnapshot.resource,
        servers: [...selectedStunServers.map(({ server }) => server), ...turnCandidates],
        stun,
        turn,
      };
    })();
  }

  return icePreparationPromise;
}

/** Returns once three usable STUN providers have replied, while diagnostics keep measuring in the background. */
export function prepareIceServersForConnection(listener?: IcePreparationListener): Promise<IceConnectionPreparationResult> {
  void prepareIceServers(listener);
  return iceConnectionPreparationPromise ?? Promise.resolve({ servers: [] });
}

export function preloadIceServers(): void {
  void prepareIceServers();
}

export function stopObservingIceServers(listener: IcePreparationListener): void {
  icePreparationListeners.delete(listener);
}


const V2_RECONNECT_DELAYS = [250, 500, 1_000, 2_000, 4_000, 5_000] as const;
const MAX_SIGNALING_HEARTBEAT_MISSES = 4;
const SEAT_LEASE_LOCAL_GRACE_MS = 5_000;
const CHAT_READ_RECEIPT_LIMIT = 512;
type V2HelloMode = "new" | "resume-signaling" | "restart-peer";

function v2ResumeKey(roomId: string): string {
  return `zestsend:room:${encodeURIComponent(roomId)}:resume`;
}

function readReceiptStorageKey(roomId: string): string {
  return `zestsend:room:${encodeURIComponent(roomId)}:read-receipts`;
}

function v2ReadResumeToken(roomId: string): string | null {
  try {
    const token = window.sessionStorage.getItem(v2ResumeKey(roomId));
    return token && token.length <= 512 ? token : null;
  } catch {
    return null;
  }
}

function v2WriteResumeToken(roomId: string, token: string | null): void {
  try {
    const key = v2ResumeKey(roomId);
    if (token) window.sessionStorage.setItem(key, token);
    else window.sessionStorage.removeItem(key);
  } catch {
    // sessionStorage is optional in private browsing contexts.
  }
}

function v2Epoch(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

type V2Signal = SignalMessage & { from?: string; peerId?: string };

type PeerTransaction = {
  peer: RTCPeerConnection;
  generation: number;
  key: string;
  phase: "offering" | "waiting-answer" | "answering" | "connecting" | "connected";
  descriptions: RTCSessionDescriptionInit[];
  candidates: RTCIceCandidateInit[];
  receivedCandidates: Set<string>;
  localCandidates: Map<string, RTCIceCandidateInit>;
  sentCandidates: Set<string>;
  sentEpoch: number;
  offer?: RTCSessionDescriptionInit;
  answer?: RTCSessionDescriptionInit;
  remoteOfferSdp?: string;
  appliedAnswerSdp?: string;
  descriptionPending: boolean;
  draining: Promise<void> | null;
  timers: number[];
  offerTimersStarted: boolean;
  deadlineAt: number;
};

type PeerRecovery = { key: string; timer?: number; deadline?: number };

/** WebRTC session with resumable signaling and peer renegotiation. */
export class NativeWebRTCSession {
  private channels: Record<DataChannelName, RTCDataChannel | null> = { bulk: null, collaboration: null, control: null, interactive: null };
  private collaborationListeners = new Set<(data: ArrayBuffer) => void>();
  private collaborationStatusListeners = new Set<(ready: boolean) => void>();
  private chatReplySupportListeners = new Set<(support: ChatReplySupport) => void>();
  private chatReplySupportState: ChatReplySupport = "unknown";
  private chatReplySupportTimer: number | undefined;
  private chatImageSupportListeners = new Set<(support: ChatImageSupport) => void>();
  private chatImageSupportState: ChatImageSupport = "unknown";
  private chatImageSupportTimer: number | undefined;
  private chatFileSupportListeners = new Set<(support: ChatFileSupport) => void>();
  private chatFileSupportState: ChatFileSupport = "unknown";
  private chatFileSupportTimer: number | undefined;
  private imageUploadAuthorizationListeners = new Set<() => void>();
  private readonly calendarListeners = new Set<(message: CalendarServerMessage) => void>();
  private calendarAvailableState = false;
  private calendarHasUpcomingMarksState = false;
  private closed = false;
  private suspended = false;
  private leaving = false;
  private p2pState: P2PSessionState = "waiting";
  private signalingState: SignalingSessionState = "connecting";
  private seatState: RoomSeatState = "unassigned";
  private remoteSeatState: RemoteSeatState = "unknown";
  private latestStatus: SessionStatus = {
    p2pState: "waiting",
    remoteSeatState: "unknown",
    seatState: "unassigned",
    signalingState: "connecting",
    state: "connecting",
  };
  private hasAdmittedSeat = false;
  private peer: RTCPeerConnection | null = null;
  private peerGeneration = 0;
  private transaction: PeerTransaction | null = null;
  private negotiationReady = false;
  private recovery: PeerRecovery | null = null;
  private recoveryAttempt = 0;
  private connectedNotified = false;
  private pendingSignals: V2Signal[] = [];
  private remoteParticipantJoined = false;
  private remoteSignalingDisconnected = false;
  private remoteSlotId: string | null = null;
  // The stable slot survives RTC peer-session rotations and transport suspension.
  private rememberedRemoteSlotId: string | null = null;
  private remotePeerSessionId: string | null = null;
  private peerLocalSlotId: string | null = null;
  private peerLocalSessionId: string | null = null;
  private initiator = false;
  private slotId: string | null = null;
  private peerSessionId: string | null = null;
  private offererSlotId: string | null = null;
  private epoch = 0;
  private resumeToken: string | null;
  private selectedServers: RTCIceServer[] = [];
  private readyForPeerConnection = false;
  private icePreparationListener: IcePreparationListener | null = null;
  private icePreparationPromise: Promise<void> | null = null;
  private socket: WebSocket | null = null;
  private socketGeneration = 0;
  private socketMode: V2HelloMode = "new";
  private reconnectMode: V2HelloMode = "new";
  private reconnectAttempt = 0;
  private reconnectTimer: number | undefined;
  private heartbeatTimer: number | undefined;
  private heartbeatStartedAt: number | null = null;
  private heartbeatMisses = 0;
  private heartbeatProtocol: SignalingHeartbeatProtocol = "legacy-json";
  private seatLeaseTimer: number | undefined;
  private leaveAckTimer: number | undefined;
  private progress = initialProgress();
  private dataChannelPingStartedAt: number | null = null;
  private dataChannelPingTimer: number | undefined;
  private dataChannelPingTimeout: number | undefined;
  private receivedBytes = 0;
  private sentBytes = 0;
  private readonly receivedChatScopes = new Map<string, string | null>();
  private readReceiptScope: string | null = null;
  private readonly readReceiptIds = new Set<string>();
  private fileTransferManager: FileTransferManager | null = null;
  private mediaTransport: MediaTransport;

  constructor(
    private readonly roomId: string,
    private readonly onProgress: (progress: ConnectionProgress) => void,
    private readonly onConnected: (session: NativeWebRTCSession) => void,
    private readonly onError: (message: string) => void,
    private readonly onRoomFull: () => void,
    private readonly onPeerLeft: () => void,
    private readonly onConnectionRoute: (route: ConnectionRoute) => void,
    private readonly onInteractiveMessage: (message: InteractiveMessage) => void,
    private readonly onChatReceipt: (id: string, status: ChatReceiptStatus) => void,
    private readonly onChatTyping: () => void,
    private readonly onSharedPlaybackMessage: (message: SharedPlaybackMessage) => void,
    private readonly onStatus: (status: SessionStatus) => void = () => undefined,
    private readonly onPeerReplaced: (sameSeat: boolean) => void = () => undefined,
  ) {
    this.resumeToken = v2ReadResumeToken(roomId);
    this.mediaTransport = new MediaTransport(
      (message) => this.sendControlMessage(message),
      undefined,
      () => this.updateDataTransferProgress(),
    );
  }

  connect(): void {
    if (this.closed || this.suspended) return;
    this.reportStatus({ detail: "Opening signaling socket", state: "connecting", signalingState: "connecting" });
    void this.prepareIceServers();
    this.openSocket(this.resumeToken ? "resume-signaling" : "new", true);
  }

  /**
   * Releases browser transports while retaining the tab-local lease token.
   * `pageshow` can call resume() when the document returns from bfcache.
   */
  suspend(): void {
    if (this.closed || this.suspended) return;
    this.suspended = true;
    this.clearSeatLeaseTimer();
    this.reportStatus({
      detail: "Suspending room transports",
      p2pState: "recovering",
      seatState: this.seatState === "confirmed" ? "grace" : this.seatState,
      signalingState: "reconnecting",
      state: "reconnecting",
    });
    this.clearReconnectTimer();
    this.cancelPeerRecovery();
    this.invalidateTransaction();
    this.negotiationReady = false;
    this.stopHeartbeat();
    this.stopDataChannelLatencyProbe();
    this.socketGeneration += 1;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try { socket.close(1_000, "Page hidden"); } catch { /* already closed */ }
    }
    this.closeDataChannels();
    this.mediaTransport.detachPeer();
    this.peer?.close();
    this.peer = null;
    this.peerLocalSlotId = null;
    this.peerLocalSessionId = null;
    this.pendingSignals = [];
    this.connectedNotified = false;
  }

  /** Reopens a suspended session without asking the user for a token. */
  resume(): void {
    if (this.closed || !this.suspended) return;
    this.suspended = false;
    this.reportStatus({ detail: "Reconnecting signaling socket", p2pState: "waiting", signalingState: "connecting", state: "reconnecting" });
    if (!this.readyForPeerConnection) {
      if (this.icePreparationListener) stopObservingIceServers(this.icePreparationListener);
      this.icePreparationListener = null;
      this.icePreparationPromise = null;
    }
    this.remoteParticipantJoined = false;
    this.remoteSignalingDisconnected = false;
    this.remoteSlotId = null;
    this.rememberedRemoteSlotId = null;
    this.remotePeerSessionId = null;
    this.remoteSeatState = "unknown";
    this.reportStatus({ detail: "Reconnecting signaling socket", state: "reconnecting" });
    void this.prepareIceServers();
    this.openSocket(this.resumeToken ? "resume-signaling" : "new", true);
  }

  /** Explicit leave releases the seat and clears the tab-local resume token. */
  close(): void {
    if (this.leaving) return;
    if (this.closed && !this.socket) return;
    this.closed = true;
    this.leaving = true;
    this.hasAdmittedSeat = false;
    this.seatState = "unassigned";
    this.reportStatus({ p2pState: "disconnected", seatState: "unassigned", signalingState: "closed", state: "closed" });
    this.clearReconnectTimer();
    this.cancelPeerRecovery();
    this.invalidateTransaction();
    this.negotiationReady = false;
    this.stopHeartbeat();
    this.stopDataChannelLatencyProbe();
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sendSocket({ type: "leave" });
      this.leaveAckTimer = window.setTimeout(() => this.finishClose(), 500);
    } else {
      this.finishClose();
    }
  }

  private finishClose(preserveResumeToken = false): void {
    const sessionResumeToken = this.resumeToken;
    this.cancelPeerRecovery();
    this.invalidateTransaction();
    this.negotiationReady = false;
    this.clearReconnectTimer();
    this.clearSeatLeaseTimer();
    if (this.leaveAckTimer !== undefined) {
      window.clearTimeout(this.leaveAckTimer);
      this.leaveAckTimer = undefined;
    }
    if (this.icePreparationListener) {
      stopObservingIceServers(this.icePreparationListener);
      this.icePreparationListener = null;
    }
    this.stopHeartbeat();
    this.stopDataChannelLatencyProbe();
    this.closeDataChannels();
    this.mediaTransport.dispose();
    this.peer?.close();
    this.peer = null;
    this.peerLocalSlotId = null;
    this.peerLocalSessionId = null;
    this.socket?.close(1_000, "Leaving room");
    this.socket = null;
    this.leaving = false;
    this.suspended = false;
    this.hasAdmittedSeat = false;
    this.p2pState = "disconnected";
    this.signalingState = "closed";
    if (!preserveResumeToken) this.seatState = "unassigned";
    if (!preserveResumeToken) {
      // A remounted session can rotate the shared tab token while an older
      // session is still waiting for its leave acknowledgement. Only clear
      // storage when it still belongs to this session.
      if (sessionResumeToken && v2ReadResumeToken(this.roomId) === sessionResumeToken) {
        v2WriteResumeToken(this.roomId, null);
      }
      this.resumeToken = null;
    }
  }

  send(data: string | ArrayBuffer | Blob): boolean { return this.sendOnChannel("interactive", data); }
  sendBulk(data: string | ArrayBuffer | Blob): boolean { return this.sendOnChannel("bulk", data); }
  sendCollaboration(data: ArrayBuffer): boolean { return this.sendOnChannel("collaboration", data); }
  sendControlMessage(message: { type: string; [key: string]: unknown }): boolean {
    return this.sendOnChannel("control", JSON.stringify(message));
  }
  get calendarAvailable(): boolean { return this.calendarAvailableState; }
  get calendarHasUpcomingMarks(): boolean { return this.calendarHasUpcomingMarksState; }
  sendCalendar(message: CalendarClientMessage): boolean {
    return this.calendarAvailable && this.signalingState === "connected" && this.seatState === "confirmed"
      && this.sendSocket(message);
  }
  subscribeCalendar(listener: (message: CalendarServerMessage) => void): () => void {
    this.calendarListeners.add(listener);
    return () => { this.calendarListeners.delete(listener); };
  }
  attachFileTransferManager(manager: FileTransferManager | null): void { this.fileTransferManager = manager; }
  get dataChannel(): RTCDataChannel | null { return this.channels.interactive; }
  get localRoomSeatId(): string | null { return this.slotId; }
  get collaborationReady(): boolean { return this.channels.collaboration?.readyState === "open"; }
  get collaborationBufferedAmount(): number { return this.channels.collaboration?.bufferedAmount ?? 0; }
  get media(): MediaTransport { return this.mediaTransport; }
  get lifecycle(): Pick<SessionStatus, "p2pState" | "remoteSeatState" | "seatState" | "signalingState"> {
    return {
      p2pState: this.p2pState,
      remoteSeatState: this.remoteSeatState,
      seatState: this.seatState,
      signalingState: this.signalingState,
    };
  }

  private reportStatus(status: SessionStatusUpdate): void {
    if (status.p2pState !== undefined) this.p2pState = status.p2pState;
    if (status.remoteSeatState !== undefined) this.remoteSeatState = status.remoteSeatState;
    if (status.seatState !== undefined) this.seatState = status.seatState;
    if (status.signalingState !== undefined) this.signalingState = status.signalingState;
    this.latestStatus = {
      ...this.latestStatus,
      ...status,
      p2pState: this.p2pState,
      remoteSeatState: this.remoteSeatState,
      seatState: this.seatState,
      signalingState: this.signalingState,
    };
    this.onStatus({ ...this.latestStatus });
    for (const listener of this.imageUploadAuthorizationListeners) listener();
  }

  private isP2PHealthy(): boolean {
    return this.peer?.connectionState === "connected" && this.openDataChannelCount() === DATA_CHANNEL_COUNT;
  }

  private currentP2PState(): P2PSessionState {
    if (this.isP2PHealthy()) return "connected";
    if (this.peer?.connectionState === "failed" || this.peer?.connectionState === "disconnected") return "recovering";
    if (this.peer || this.remoteParticipantJoined) return "negotiating";
    return "waiting";
  }

  subscribeCollaboration(listener: (data: ArrayBuffer) => void): () => void {
    this.collaborationListeners.add(listener);
    return () => this.collaborationListeners.delete(listener);
  }

  subscribeCollaborationStatus(listener: (ready: boolean) => void): () => void {
    this.collaborationStatusListeners.add(listener);
    listener(this.collaborationReady);
    return () => this.collaborationStatusListeners.delete(listener);
  }

  get chatReplySupport(): ChatReplySupport { return this.chatReplySupportState; }

  subscribeChatReplySupport(listener: (support: ChatReplySupport) => void): () => void {
    this.chatReplySupportListeners.add(listener);
    listener(this.chatReplySupportState);
    return () => this.chatReplySupportListeners.delete(listener);
  }

  get chatImageSupport(): ChatImageSupport { return this.chatImageSupportState; }

  subscribeChatImageSupport(listener: (support: ChatImageSupport) => void): () => void {
    this.chatImageSupportListeners.add(listener);
    listener(this.chatImageSupportState);
    return () => this.chatImageSupportListeners.delete(listener);
  }

  get chatFileSupport(): ChatFileSupport { return this.chatFileSupportState; }

  subscribeChatFileSupport(listener: (support: ChatFileSupport) => void): () => void {
    this.chatFileSupportListeners.add(listener);
    listener(this.chatFileSupportState);
    return () => this.chatFileSupportListeners.delete(listener);
  }

  /** Upload authorization is distinct from P2P health and must still be verified by the server. */
  getImageUploadAuthorization(): string | null {
    if (this.closed || this.suspended || !this.hasAdmittedSeat
      || (this.seatState !== "confirmed" && this.seatState !== "grace")) return null;
    return this.resumeToken;
  }

  /** A rejected old token may be retried once after an authoritative welcome rotates it. */
  waitForImageUploadAuthorization(previousToken: string | null, signal?: AbortSignal): Promise<string | null> {
    if (this.closed || this.suspended || signal?.aborted) return Promise.resolve(null);
    const current = this.getImageUploadAuthorization();
    if (current && current !== previousToken) return Promise.resolve(current);
    return new Promise((resolve) => {
      let timeout: number | undefined;
      const finish = (token: string | null) => {
        if (timeout !== undefined) window.clearTimeout(timeout);
        this.imageUploadAuthorizationListeners.delete(changed);
        signal?.removeEventListener("abort", aborted);
        resolve(token);
      };
      const changed = () => {
        if (this.closed || this.suspended) { finish(null); return; }
        const token = this.getImageUploadAuthorization();
        if (token && token !== previousToken) finish(token);
      };
      const aborted = () => finish(null);
      timeout = window.setTimeout(() => finish(null), 5_000);
      this.imageUploadAuthorizationListeners.add(changed);
      signal?.addEventListener("abort", aborted, { once: true });
      changed();
    });
  }

  sendChatMessage(id: string, text: string): boolean {
    const message = text.trim();
    if (!id || id.length > 128 || !message || message.length > CHAT_TEXT_MAX_LENGTH) return false;
    return this.sendOnChannel("interactive", JSON.stringify({ id, text: message, type: "chat" satisfies InteractiveMessage["type"] }));
  }

  sendRichChatMessage(message: RichChatMessage): boolean {
    if (!isRichChatMessage(message)
      || (message.images.length > 0 && this.chatImageSupportState !== "supported")
       || (message.reply && this.chatReplySupportState !== "supported")
       || (message.version === 3 && this.chatFileSupportState !== "supported")) return false;
    return this.sendOnChannel("interactive", JSON.stringify(message));
  }

  private setChatReplySupport(support: ChatReplySupport): void {
    if (this.chatReplySupportTimer !== undefined) window.clearTimeout(this.chatReplySupportTimer);
    this.chatReplySupportTimer = undefined;
    if (this.chatReplySupportState === support) return;
    this.chatReplySupportState = support;
    for (const listener of this.chatReplySupportListeners) listener(support);
  }

  private setChatImageSupport(support: ChatImageSupport): void {
    if (this.chatImageSupportTimer !== undefined) window.clearTimeout(this.chatImageSupportTimer);
    this.chatImageSupportTimer = undefined;
    if (this.chatImageSupportState === support) return;
    this.chatImageSupportState = support;
    for (const listener of this.chatImageSupportListeners) listener(support);
  }

  private setChatFileSupport(support: ChatFileSupport): void {
    if (this.chatFileSupportTimer !== undefined) window.clearTimeout(this.chatFileSupportTimer);
    this.chatFileSupportTimer = undefined;
    if (this.chatFileSupportState === support) return;
    this.chatFileSupportState = support;
    for (const listener of this.chatFileSupportListeners) listener(support);
  }

  private announceChatCapabilities(channel: RTCDataChannel): void {
    this.sendDataChannelControl({ type: "chat-capabilities", version: 1, richImages: true });
    this.sendDataChannelControl({ type: "chat-reply-capabilities", version: 1, replies: true });
    this.sendDataChannelControl({ type: "chat-file-capabilities", version: 1, richFiles: true });
    if (this.chatFileSupportState === "unknown") {
      this.chatFileSupportTimer = window.setTimeout(() => {
        if (this.channels.control === channel && !this.closed && !this.suspended) this.setChatFileSupport("unsupported");
      }, 2_000);
    }
    if (this.chatReplySupportState === "unknown") {
      this.chatReplySupportTimer = window.setTimeout(() => {
        if (this.channels.control === channel && !this.closed && !this.suspended) this.setChatReplySupport("unsupported");
      }, 2_000);
    }
    if (this.chatImageSupportState !== "unknown") return;
    this.chatImageSupportTimer = window.setTimeout(() => {
      if (this.channels.control === channel && !this.closed && !this.suspended) this.setChatImageSupport("unsupported");
    }, 2_000);
  }

  private sendOnChannel(channelName: DataChannelName, data: string | ArrayBuffer | Blob): boolean {
    const channel = this.channels[channelName];
    if (channel?.readyState !== "open") return false;
    if (channelName === "bulk" && channel.bufferedAmount > 3 * 1024 * 1024) return false;
    try {
      if (typeof data === "string") channel.send(data);
      else if (data instanceof Blob) channel.send(data);
      else if (data instanceof ArrayBuffer) channel.send(data);
      else channel.send(data as any);
    } catch { return false; }
    this.sentBytes += dataSize(data);
    this.updateDataTransferProgress();
    return true;
  }

  async getTransportDiagnostics(): Promise<WebRTCTransportDiagnostics> {
    const bufferedAmount: WebRTCTransportDiagnostics["bufferedAmount"] = {
      bulk: this.channels.bulk?.readyState === "open" ? this.channels.bulk.bufferedAmount : null,
      collaboration: this.channels.collaboration?.readyState === "open" ? this.channels.collaboration.bufferedAmount : null,
      control: this.channels.control?.readyState === "open" ? this.channels.control.bufferedAmount : null,
      interactive: this.channels.interactive?.readyState === "open" ? this.channels.interactive.bufferedAmount : null,
    };
    const fallback = {
      availableOutgoingBitrate: null, bufferedAmount, bytesReceived: null, bytesSent: null,
      currentRoundTripTime: null, localCandidateType: null, localProtocol: null,
      packetsRetransmitted: null, packetsDiscardedOnSend: null, remoteCandidateType: null,
      remoteProtocol: null, relayProtocol: null, sctpCongestionWindow: null,
      sctpReceiverWindow: null, sctpSmoothedRoundTripTime: null, sctpState: null,
    } satisfies WebRTCTransportDiagnostics;
    if (!this.peer) return fallback;
    try {
      const stats = await this.peer.getStats();
      for (const report of stats.values()) {
        if (report.type !== "candidate-pair" || report.state !== "succeeded" || (report.selected !== true && report.nominated !== true)) continue;
        const local = report.localCandidateId ? stats.get(report.localCandidateId) : undefined;
        const remote = report.remoteCandidateId ? stats.get(report.remoteCandidateId) : undefined;
        const sctp = [...stats.values()].find((entry) => entry.type === "sctp");
        return {
          availableOutgoingBitrate: typeof report.availableOutgoingBitrate === "number" ? report.availableOutgoingBitrate : null,
          bufferedAmount,
          bytesReceived: typeof report.bytesReceived === "number" ? report.bytesReceived : null,
          bytesSent: typeof report.bytesSent === "number" ? report.bytesSent : null,
          currentRoundTripTime: typeof report.currentRoundTripTime === "number" ? report.currentRoundTripTime * 1_000 : null,
          localCandidateType: typeof local?.candidateType === "string" ? local.candidateType : null,
          localProtocol: typeof local?.protocol === "string" ? local.protocol : null,
          packetsRetransmitted: typeof report.packetsRetransmitted === "number" ? report.packetsRetransmitted : null,
          packetsDiscardedOnSend: typeof report.packetsDiscardedOnSend === "number" ? report.packetsDiscardedOnSend : null,
          remoteCandidateType: typeof remote?.candidateType === "string" ? remote.candidateType : null,
          remoteProtocol: typeof remote?.protocol === "string" ? remote.protocol : null,
          relayProtocol: typeof local?.relayProtocol === "string" ? local.relayProtocol : null,
          sctpCongestionWindow: typeof sctp?.congestionWindow === "number" ? sctp.congestionWindow : null,
          sctpReceiverWindow: typeof sctp?.receiverWindow === "number" ? sctp.receiverWindow : null,
          sctpSmoothedRoundTripTime: typeof sctp?.smoothedRoundTripTime === "number" ? sctp.smoothedRoundTripTime * 1_000 : null,
          sctpState: typeof sctp?.state === "string" ? sctp.state : null,
        };
      }
    } catch { /* stats are optional */ }
    return fallback;
  }

  private async prepareIceServers(): Promise<void> {
    if (this.icePreparationPromise) return this.icePreparationPromise;
    this.icePreparationPromise = (async () => {
      const listener: IcePreparationListener = (step, status) => this.setStep(step, status);
      this.icePreparationListener = listener;
      try { this.selectedServers = (await prepareIceServersForConnection(listener)).servers; } catch { this.selectedServers = []; }
      if (this.closed || this.suspended) return;
      this.readyForPeerConnection = true;
      if (!this.remoteParticipantJoined) this.setStep("p2p", { state: "pending", detail: "Waiting for the other participant to join the room" });
      this.coordinateNegotiation();
    })();
    return this.icePreparationPromise;
  }

  private openSocket(mode: V2HelloMode, resetBackoff = false): void {
    if (this.closed || this.suspended) return;
    if (this.seatState === "expired" && this.isP2PHealthy()) return;
    this.clearReconnectTimer();
    if (resetBackoff) this.reconnectAttempt = 0;
    this.stopHeartbeat();
    const previous = this.socket;
    if (previous && previous.readyState !== WebSocket.CLOSED) {
      previous.onopen = null; previous.onmessage = null; previous.onerror = null; previous.onclose = null;
      previous.close(1_000, "Replacing signaling socket");
    }
    this.socketMode = mode;
    this.reconnectMode = mode;
    this.heartbeatMisses = 0;
    this.heartbeatStartedAt = null;
    const generation = ++this.socketGeneration;
    this.reportStatus({
      detail: mode === "new" ? "Opening signaling socket" : "Verifying the room seat",
      signalingState: "connecting",
      state: this.isP2PHealthy() ? "connected" : "connecting",
    });
    this.setStep("websocket", { state: "checking", detail: "Opening signaling socket" });
    try {
      const socket = new WebSocket(websocketUrl(this.roomId));
      this.socket = socket;
      socket.onopen = () => {
        if (generation !== this.socketGeneration || this.closed || this.suspended) return;
        this.setStep("websocket", { state: "active", detail: "Signaling socket connected" });
        const token = mode === "new" ? undefined : this.resumeToken ?? undefined;
        this.sendSocket({
          type: "hello",
          mode,
          ...(token ? { resumeToken: token } : {}),
          capabilities: [SIGNALING_HEARTBEAT_CAPABILITY],
        });
        void this.prepareIceServers();
      };
      socket.onmessage = (event) => {
        if (generation === this.socketGeneration && !this.suspended && (!this.closed || this.leaving)) {
          this.handleSocketMessage(String(event.data));
        }
      };
      socket.onerror = () => {
        if (generation !== this.socketGeneration || this.closed || this.suspended) return;
        this.setStep("websocket", { state: "error", detail: "The signaling WebSocket could not be opened." });
        try { socket.close(1_011, "Signaling socket error"); } catch { /* close event will handle retry */ }
      };
      socket.onclose = () => {
        if (generation !== this.socketGeneration) return;
        this.stopHeartbeat(); this.socket = null;
        if (this.closed || this.suspended) return;
        if (this.hasAdmittedSeat) {
          this.seatState = "grace";
          this.scheduleSeatLeaseExpiry();
        }
        this.setStep("websocket", { state: "checking", detail: "Signaling socket closed" });
        this.reportStatus({
          detail: "Signaling socket is reconnecting",
          p2pState: this.currentP2PState(),
          seatState: this.seatState,
          signalingState: "reconnecting",
          state: this.isP2PHealthy() ? "connected" : "reconnecting",
        });
        if (this.seatState === "expired" && this.isP2PHealthy()) return;
        this.scheduleSocketReconnect(this.reconnectMode);
      };
    } catch { this.scheduleSocketReconnect(mode); }
  }

  private handleSocketMessage(rawMessage: string): void {
    if (rawMessage === SIGNALING_HEARTBEAT_RESPONSE) {
      this.handleSignalingHeartbeatResponse();
      return;
    }
    let message: ServerMessage;
    try { message = JSON.parse(rawMessage) as ServerMessage; } catch { return; }
    if (message.type === "welcome") {
      const oldLocalIdentity = `${this.slotId}:${this.peerSessionId}`;
      const hadRemoteParticipant = this.remoteParticipantJoined;
      const p2pHealthy = this.isP2PHealthy();
      this.hasAdmittedSeat = true;
      this.calendarAvailableState = this.roomId === ROOM_CALENDAR_ROOM_ID && message.calendarAvailable === true;
      this.calendarHasUpcomingMarksState = this.calendarAvailable && message.calendarHasUpcomingMarks === true;
      this.clearSeatLeaseTimer();
      this.heartbeatProtocol = message.heartbeatProtocol === "auto-response-v3" ? "auto-response-v3" : "legacy-json";
      this.startHeartbeat(this.socketGeneration, this.heartbeatProtocol);
      this.slotId = message.slotId ?? message.peerId ?? this.slotId;
      this.peerSessionId = message.peerSessionId ?? this.peerSessionId;
      this.offererSlotId = message.offererSlotId ?? this.offererSlotId;
      const epoch = v2Epoch(message.epoch);
      if (epoch !== undefined) this.epoch = Math.max(this.epoch, epoch);
      if (typeof message.resumeToken === "string" && message.resumeToken.length <= 512) {
        this.resumeToken = message.resumeToken; v2WriteResumeToken(this.roomId, message.resumeToken);
      }
      // Once admitted, ordinary signaling reconnects must resume this seat;
      // only an explicit peer restart should rotate the peer session.
      this.reconnectMode = this.resumeToken ? "resume-signaling" : "new";
      this.initiator = message.offererSlotId ? message.offererSlotId === this.slotId : message.isInitiator;
      this.remoteParticipantJoined = message.peerCount > 1;
      if (this.remoteParticipantJoined) this.remoteSeatState = "present";
      if (!this.remoteParticipantJoined) {
        this.remoteSignalingDisconnected = hadRemoteParticipant;
        if (!p2pHealthy && !this.transaction) {
          this.remoteSlotId = null;
          this.rememberedRemoteSlotId = null;
          this.remotePeerSessionId = null;
          this.remoteSeatState = "unknown";
        }
      } else {
        this.remoteSignalingDisconnected = false;
      }
      if (oldLocalIdentity !== `${this.slotId}:${this.peerSessionId}` && this.transaction) this.resetPeerForNegotiation();
      this.reconnectAttempt = 0;
      this.setStep("websocket", { state: "active", detail: "Signaling socket connected" });
      this.reportStatus({
        detail: "Signaling socket connected",
        p2pState: this.currentP2PState(),
        remoteSeatState: this.remoteSeatState,
        seatState: "confirmed",
        signalingState: "connected",
        state: "connected",
      });
      if (!this.initiator && !this.peer) this.setStep("p2p", { state: "pending", detail: "Waiting for connection offer" });
      // A full page refresh can resume the signaling lease without retaining
      // the old RTCPeerConnection. Ask the room to rotate the peer session so
      // both sides receive a fresh negotiate event.
      if (message.resumed && message.peerCount > 1 && !this.peer && this.socketMode === "resume-signaling" && !this.recovery) {
        this.requestPeerRestart();
        return;
      }
      this.coordinateNegotiation();
      return;
    }
    if (message.type === "calendar-month" || message.type === "calendar-change" || message.type === "calendar-presence"
      || message.type === "calendar-ack" || message.type === "calendar-error") {
      if (this.calendarAvailable && this.seatState === "confirmed") {
        if (message.type === "calendar-presence") this.calendarHasUpcomingMarksState = message.hasUpcomingMarks;
        for (const listener of this.calendarListeners) listener(message);
      }
      return;
    }
    if (message.type === "pong") {
      this.handleSignalingHeartbeatResponse();
      return;
    }
    if (message.type === "left") { if (this.leaving) this.finishClose(); return; }
    if (message.type === "peer-ready" || message.type === "negotiate") {
      if (!this.updateRemoteMetadata(message)) return;
      this.remoteParticipantJoined = true;
      this.remoteSignalingDisconnected = false;
      this.remoteSeatState = "present";
      if (message.type === "negotiate") {
        if (this.recovery && this.recovery.key !== this.peerIdentityKey()) this.cancelPeerRecovery();
        if (!this.recovery) this.negotiationReady = true;
      }
      if (!this.isP2PHealthy()) this.reportStatus({ p2pState: this.currentP2PState(), remoteSeatState: "present", state: this.signalingState === "connected" ? "connected" : "reconnecting" });
      if (!this.readyForPeerConnection) this.setStep("p2p", { state: "checking", detail: "Peer joined, preparing P2P connection" });
      // `peer-ready` is an admission hint. The worker follows it with a
      // recipient-relative `negotiate` event; waiting for that event avoids
      // creating an offer that is immediately invalidated by the new epoch.
      this.coordinateNegotiation();
      return;
    }
    if (message.type === "peer-disconnected" || message.type === "peer-reconnected") {
      if (!this.updateRemoteMetadata(message as unknown as { epoch?: number; peerId?: string; peerSessionId?: string; slotId?: string; offererSlotId?: string })) return;
      if (message.type === "peer-disconnected") {
        this.remoteSignalingDisconnected = true;
        this.remoteSeatState = "grace";
        this.reportStatus({
          detail: "Waiting for the other participant to reconnect",
          p2pState: this.currentP2PState(),
          remoteSeatState: "grace",
          state: this.isP2PHealthy() ? "connected" : "reconnecting",
        });
      } else {
        this.remoteParticipantJoined = true;
        this.remoteSignalingDisconnected = false;
        this.remoteSeatState = "present";
        this.reportStatus({ detail: "Signaling socket connected", remoteSeatState: "present", state: "connected" });
        // A signaling resume alone does not authorize a second offer on the
        // same PC. A refreshed document will request its own session rotation.
        if (!this.peer && !this.recovery) this.requestPeerRestart();
        else this.coordinateNegotiation();
      }
      return;
    }
    if (message.type === "replaced") {
      this.closed = true;
      this.hasAdmittedSeat = false;
      this.clearSeatLeaseTimer();
      this.seatState = "replaced";
      this.finishClose(true);
      this.reportStatus({ detail: "Signaling connection replaced", seatState: "replaced", signalingState: "closed", p2pState: "disconnected", state: "closed" });
      return;
    }
    if (message.type === "signal") {
      const signal = message as V2Signal;
      signal.fromSlotId ??= signal.from ?? signal.peerId;
      if (!this.acceptSignal(signal)) return;
      this.pendingSignals.push(signal); void this.flushSignals(); return;
    }
    if (message.type === "peer-left") {
      const eventEpoch = v2Epoch(message.epoch);
      if (eventEpoch !== undefined && this.epoch !== 0 && eventEpoch < this.epoch) return;
      if (message.peerSessionId && this.remotePeerSessionId && message.peerSessionId !== this.remotePeerSessionId) return;
      if (eventEpoch !== undefined && eventEpoch > this.epoch) {
        this.epoch = eventEpoch;
        this.pendingSignals = [];
      }
      this.remoteParticipantJoined = false;
      this.remoteSignalingDisconnected = false;
      if (message.reason === "lease-expired" && this.isP2PHealthy()) {
        this.remoteSeatState = "expired";
        this.reportStatus({
          detail: "The other room seat expired; preserving the existing peer connection.",
          p2pState: "connected",
          remoteSeatState: "expired",
          state: this.signalingState === "connected" ? "connected" : "reconnecting",
        });
        return;
      }
      this.remoteSeatState = message.reason === "lease-expired" ? "expired" : "unknown";
      this.remoteSlotId = null;
      this.rememberedRemoteSlotId = null;
      this.remotePeerSessionId = null;
      this.stopDataChannelLatencyProbe(); this.closeDataChannels(); this.mediaTransport.detachPeer();
      this.cancelPeerRecovery(); this.invalidateTransaction(); this.negotiationReady = false;
      this.peer?.close(); this.peer = null; this.connectedNotified = false;
      this.reportStatus({ detail: "Waiting for another participant", p2pState: "waiting", remoteSeatState: this.remoteSeatState, state: "connected" });
      this.setStep("p2p", { state: "pending", detail: "Waiting for the other participant to join the room" });
      this.setStep("dataChannel", { channels: 0, state: "pending", detail: "Waiting for data channel", transferred: this.dataTransfer() });
      this.onPeerLeft(); return;
    }
    if (message.type === "error") {
      if (message.code === "room-full") { this.clearReconnectTimer(); this.onRoomFull(); return; }
      if (message.code === "room-reserved") {
        this.setStep("websocket", { state: "checking", detail: "Room temporarily reserved; retrying automatically" });
        this.reportStatus({ detail: "Room temporarily reserved; retrying automatically", retryAfterMs: message.retryAfterMs, signalingState: "reconnecting", state: this.isP2PHealthy() ? "connected" : "reserved" });
        this.scheduleReservedRetry(message.retryAfterMs); return;
      }
      if (message.code === "resume-invalid") {
        const p2pHealthy = this.isP2PHealthy();
        this.hasAdmittedSeat = false;
        this.clearSeatLeaseTimer();
        this.resumeToken = null;
        v2WriteResumeToken(this.roomId, null);
        this.reconnectMode = "new";
        this.reportStatus({
          detail: p2pHealthy
            ? "The room seat expired. This peer connection is isolated until the room confirms a new peer."
            : "The room seat expired; joining again with a new seat.",
          p2pState: this.currentP2PState(),
          seatState: "expired",
          signalingState: "unavailable",
          state: p2pHealthy ? "connected" : "reconnecting",
        });
        if (!p2pHealthy) this.scheduleSocketReconnect("new", true);
        return;
      }
      this.fail(message.message);
    }
  }

  private updateRemoteMetadata(message: { epoch?: number; peerId?: string; peerSessionId?: string; slotId?: string; offererSlotId?: string; peers?: Array<{ slotId?: string; peerSessionId?: string }> }): boolean {
    const epoch = v2Epoch(message.epoch);
    if (epoch !== undefined && this.epoch !== 0 && epoch < this.epoch) return false;
    if (epoch !== undefined) this.epoch = Math.max(this.epoch, epoch);
    const announcedSlotId = message.slotId ?? message.peerId;
    const announcedPeerSessionId = message.peerSessionId;
    const peerFromList = message.peers?.find((peer) => peer.slotId && peer.slotId !== this.slotId);
    if (announcedSlotId && announcedSlotId !== this.slotId) {
      this.updateRemoteIdentity(announcedSlotId, announcedPeerSessionId);
    } else if (peerFromList?.slotId) {
      this.updateRemoteIdentity(peerFromList.slotId, peerFromList.peerSessionId);
    }
    if (message.offererSlotId) { this.offererSlotId = message.offererSlotId; this.initiator = this.offererSlotId === this.slotId; }
    return true;
  }

  private updateRemoteIdentity(slotId: string, peerSessionId?: string): void {
    const sameSeat = this.rememberedRemoteSlotId === slotId;
    const replaced = this.rememberedRemoteSlotId !== null && (
      !sameSeat
      || (peerSessionId !== undefined && this.remotePeerSessionId !== null && this.remotePeerSessionId !== peerSessionId)
    );
    this.remoteSlotId = slotId;
    this.rememberedRemoteSlotId = slotId;
    this.remotePeerSessionId = peerSessionId ?? this.remotePeerSessionId;
    if (replaced) {
      this.onPeerReplaced(sameSeat);
      this.resetPeerForNegotiation();
    }
  }

  private acceptSignal(signal: V2Signal): boolean {
    if (signal.fromSlotId && this.remoteSlotId && signal.fromSlotId !== this.remoteSlotId) return false;
    if (signal.peerSessionId && this.remotePeerSessionId && signal.peerSessionId !== this.remotePeerSessionId) return false;
    const epoch = v2Epoch(signal.epoch);
    if (epoch !== undefined && this.epoch !== 0 && epoch < this.epoch) return false;
    if (epoch !== undefined && epoch > this.epoch) {
      this.epoch = epoch;
    }
    if (epoch !== undefined && this.epoch === 0) this.epoch = epoch;
    if (signal.fromSlotId) this.remoteSlotId = signal.fromSlotId;
    if (signal.peerSessionId) this.remotePeerSessionId = signal.peerSessionId;
    return true;
  }

  private peerIdentityKey(): string {
    return JSON.stringify([this.slotId, this.peerSessionId, this.remoteSlotId, this.remotePeerSessionId]);
  }

  private ownsTransaction(tx: PeerTransaction): boolean {
    return !this.closed && !this.suspended && this.transaction === tx
      && this.peer === tx.peer && this.peerGeneration === tx.generation && tx.key === this.peerIdentityKey();
  }

  private invalidateTransaction(): void {
    const tx = this.transaction;
    this.transaction = null;
    if (tx) for (const timer of tx.timers) window.clearTimeout(timer);
    this.pendingSignals = [];
  }

  /** Every admission/ICE/metadata path converges here; only negotiate authorizes a PC. */
  private coordinateNegotiation(): void {
    if (this.recovery) this.schedulePeerRecovery(this.recovery);
    if (this.closed || this.suspended || !this.readyForPeerConnection || !this.remoteParticipantJoined
      || this.remoteSignalingDisconnected || this.signalingState !== "connected" || this.seatState !== "confirmed"
      || !this.negotiationReady || this.recovery) return;
    const tx = this.transaction;
    if (tx) {
      // The timeout may have elapsed while the other seat was absent. Check
      // again when signaling makes recovery possible instead of losing it.
      if (Date.now() >= tx.deadlineAt && !this.isP2PHealthy()) {
        this.requestPeerRestart();
        return;
      }
      this.flushOutgoingSignals(tx);
      void this.flushSignals();
    } else if (this.initiator) {
      void this.createOffer();
    } else {
      void this.flushSignals();
    }
  }

  private async createOffer(): Promise<void> {
    if (this.transaction || this.peer || !this.negotiationReady || this.recovery || this.closed || this.suspended) return;
    let tx: PeerTransaction | null = null;
    try {
      const peer = this.createPeerConnection();
      tx = this.transaction!;
      tx.phase = "offering";
      this.mediaTransport.prepareOffer(peer);
      for (const name of DATA_CHANNEL_NAMES) this.attachDataChannel(peer.createDataChannel(name, { ordered: name !== "bulk" }));
      this.setStep("p2p", { state: "checking", detail: "Creating P2P offer" });
      const offer = await peer.createOffer();
      if (!this.ownsTransaction(tx)) return;
      await peer.setLocalDescription(offer);
      if (!this.ownsTransaction(tx)) return;
      // Keep the original SDP stable even as localDescription gathers ICE.
      tx.offer = { type: offer.type, sdp: offer.sdp };
      tx.phase = "waiting-answer";
      tx.descriptionPending = true;
      this.flushOutgoingSignals(tx);
      void this.flushSignals();
    } catch {
      if (!tx || this.ownsTransaction(tx)) this.requestPeerRestart();
    }
  }

  private createPeerConnection(): RTCPeerConnection {
    this.reportStatus({ p2pState: "negotiating", state: this.signalingState === "connected" ? "connected" : "reconnecting" });
    const peer = new RTCPeerConnection({ iceServers: this.selectedServers });
    const generation = ++this.peerGeneration;
    const tx: PeerTransaction = {
      peer, generation, key: this.peerIdentityKey(), phase: this.initiator ? "offering" : "answering",
      descriptions: [], candidates: [], receivedCandidates: new Set(), localCandidates: new Map(),
      sentCandidates: new Set(), sentEpoch: -1, descriptionPending: false, draining: null,
      timers: [], offerTimersStarted: false, deadlineAt: Date.now() + 30_000,
    };
    this.transaction = tx;
    this.peer = peer;
    this.peerLocalSlotId = this.slotId;
    this.peerLocalSessionId = this.peerSessionId;
    tx.timers.push(window.setTimeout(() => {
      if (this.ownsTransaction(tx) && !this.isP2PHealthy()) this.requestPeerRestart();
    }, 30_000));
    peer.onicecandidate = ({ candidate }) => {
      if (!candidate || !this.ownsTransaction(tx)) return;
      const value = asCandidate(candidate);
      tx.localCandidates.set(JSON.stringify(value), value);
      this.flushOutgoingSignals(tx);
    };
    peer.ontrack = (event) => { if (this.ownsTransaction(tx)) this.mediaTransport.handleRemoteTrack(event); };
    peer.onconnectionstatechange = () => {
      if (!this.ownsTransaction(tx)) return;
      if (peer.connectionState === "failed") { this.requestPeerRestart(); return; }
      if (peer.connectionState === "connected") {
        this.setStep("p2p", { state: "active", detail: "P2P connection established" });
        this.reportStatus({ p2pState: this.currentP2PState(), state: this.isP2PHealthy() ? "connected" : "reconnecting" });
        void this.detectConnectionRoute(peer);
      }
      if (peer.connectionState === "disconnected") {
        this.reportStatus({ p2pState: "recovering", state: "reconnecting" });
        // A transient disconnect may heal; unlike failed, allow ICE a grace period.
        tx.timers.push(window.setTimeout(() => {
          if (this.ownsTransaction(tx) && peer.connectionState === "disconnected") this.requestPeerRestart();
        }, 5_000));
      }
    };
    peer.ondatachannel = ({ channel }) => { if (this.ownsTransaction(tx)) this.attachDataChannel(channel); };
    return peer;
  }

  private flushOutgoingSignals(tx: PeerTransaction): void {
    if (!this.ownsTransaction(tx) || this.signalingState !== "connected" || this.seatState !== "confirmed") return;
    if (tx.peer.connectionState === "failed" || tx.peer.connectionState === "closed") {
      this.requestPeerRestart();
      return;
    }
    if (tx.sentEpoch !== this.epoch) {
      tx.sentEpoch = this.epoch;
      tx.sentCandidates.clear();
      if (tx.phase !== "connected") tx.descriptionPending = true;
    }
    const description = tx.answer ?? (tx.appliedAnswerSdp === undefined ? tx.offer : undefined);
    if (tx.offer && !tx.offerTimersStarted) {
      tx.offerTimersStarted = true;
      for (const delay of [2_000, 6_000, 14_000]) {
        tx.timers.push(window.setTimeout(() => {
          if (!this.ownsTransaction(tx) || tx.appliedAnswerSdp !== undefined) return;
          tx.descriptionPending = true;
          this.flushOutgoingSignals(tx);
        }, delay));
      }
    }
    if (description && tx.descriptionPending && this.sendSignal({ description })) tx.descriptionPending = false;
    // ICE is replayable independently of SDP, including across signaling epochs.
    for (const [key, candidate] of tx.localCandidates) {
      if (!tx.sentCandidates.has(key) && this.sendSignal({ candidate })) tx.sentCandidates.add(key);
    }
  }

  private async flushSignals(): Promise<void> {
    if (!this.readyForPeerConnection || !this.negotiationReady || this.closed || this.suspended || this.recovery) return;
    if (!this.transaction) {
      if (!this.pendingSignals.some((signal) => signal.payload?.description?.type === "offer")) return;
      try { this.createPeerConnection(); } catch { this.requestPeerRestart(); return; }
    }
    const tx = this.transaction!;
    for (const signal of this.pendingSignals.splice(0)) {
      if ((signal.fromSlotId && signal.fromSlotId !== this.remoteSlotId)
        || (signal.peerSessionId && signal.peerSessionId !== this.remotePeerSessionId)) continue;
      const { description, candidate } = signal.payload ?? {};
      if (description) tx.descriptions.push(description);
      if (candidate) {
        const key = JSON.stringify(candidate);
        if (!tx.receivedCandidates.has(key)) {
          tx.receivedCandidates.add(key);
          tx.candidates.push(candidate);
        }
      }
    }
    if (tx.draining) return tx.draining;
    // Lock before invoking the async worker. A new transaction owns a different
    // lock, so a never-resolving old RTC operation cannot block the new offer.
    tx.draining = Promise.resolve().then(() => this.flushSignalsInternal(tx)).finally(() => {
      tx.draining = null;
      if (this.ownsTransaction(tx) && (tx.descriptions.length
        || (tx.peer.remoteDescription && tx.candidates.length) || this.pendingSignals.length)) void this.flushSignals();
    });
    return tx.draining;
  }

  private async flushSignalsInternal(tx: PeerTransaction): Promise<void> {
    const peer = tx.peer;
    while (this.ownsTransaction(tx)) {
      const description = tx.descriptions.shift();
      if (description) {
        try {
          if (description.type === "offer") {
            if (this.initiator) continue; // The room assigns exactly one offerer.
            if (tx.remoteOfferSdp !== undefined) {
              if (tx.remoteOfferSdp !== (description.sdp ?? "")) { this.requestPeerRestart(); return; }
              tx.descriptionPending = true;
              this.flushOutgoingSignals(tx);
              continue;
            }
            tx.remoteOfferSdp = description.sdp ?? "";
            tx.phase = "answering";
            await peer.setRemoteDescription(description);
            if (!this.ownsTransaction(tx)) return;
            this.mediaTransport.bindIncomingPeer(peer);
            this.setStep("p2p", { state: "checking", detail: "Accepting P2P offer" });
            const answer = await peer.createAnswer();
            if (!this.ownsTransaction(tx)) return;
            await peer.setLocalDescription(answer);
            if (!this.ownsTransaction(tx)) return;
            tx.answer = { type: answer.type, sdp: answer.sdp };
            tx.phase = "connecting";
            tx.descriptionPending = true;
            this.flushOutgoingSignals(tx);
          } else if (description.type === "answer") {
            if (!this.initiator || !tx.offer) continue;
            if (tx.appliedAnswerSdp !== undefined) {
              if (tx.appliedAnswerSdp !== (description.sdp ?? "")) this.requestPeerRestart();
              continue;
            }
            await peer.setRemoteDescription(description);
            if (!this.ownsTransaction(tx)) return;
            tx.appliedAnswerSdp = description.sdp ?? "";
            tx.descriptionPending = false;
            tx.phase = "connecting";
          }
        } catch {
          if (this.ownsTransaction(tx)) this.requestPeerRestart();
          return;
        }
        continue;
      }
      if (!peer.remoteDescription || !tx.candidates.length) return;
      const candidate = tx.candidates.shift()!;
      const ufrag = candidate.usernameFragment ?? /(?:^|\s)ufrag\s+(\S+)/.exec(candidate.candidate ?? "")?.[1];
      if (ufrag && !peer.remoteDescription.sdp?.split(/\r?\n/).includes(`a=ice-ufrag:${ufrag}`)) continue;
      try { await peer.addIceCandidate(candidate); } catch { /* A stale ICE candidate cannot invalidate an SDP transaction. */ }
    }
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    if (!isDataChannelName(channel.label)) { channel.close(); return; }
    const name = channel.label;
    const previous = this.channels[name];
    if (previous && previous !== channel) {
      previous.onclose = null;
      previous.onerror = null;
      try { previous.close(); } catch { /* already closed */ }
    }
    if (name === "control" && previous !== channel) {
      this.setChatImageSupport("unknown");
      this.setChatReplySupport("unknown");
      this.setChatFileSupport("unknown");
    }
    this.channels[name] = channel; channel.binaryType = "arraybuffer"; this.updateDataChannelProgress();
    channel.onopen = () => {
      if (this.channels[name] !== channel || this.closed || this.suspended) return;
      this.updateDataChannelProgress();
      if (name === "control") {
        this.announceChatCapabilities(channel);
        this.flushReadReceipts();
        this.startDataChannelLatencyProbe();
      }
      if (name === "collaboration") this.notifyCollaborationStatus(true);
      if (this.openDataChannelCount() === DATA_CHANNEL_COUNT && !this.connectedNotified) {
        this.connectedNotified = true;
        this.recoveryAttempt = 0;
        this.cancelPeerRecovery();
        if (this.transaction) {
          this.transaction.phase = "connected";
          this.transaction.deadlineAt = Number.POSITIVE_INFINITY;
          for (const timer of this.transaction.timers) window.clearTimeout(timer);
          this.transaction.timers = [];
        }
        this.reportStatus({ detail: "Peer-to-peer connection established", p2pState: "connected", state: "connected" });
        this.onConnected(this);
      }
      if (this.openDataChannelCount() === DATA_CHANNEL_COUNT) this.reportStatus({ p2pState: "connected", state: "connected" });
      if (this.peer) void this.detectConnectionRoute(this.peer);
    };
    channel.onmessage = (event) => {
      if (this.channels[name] !== channel) return;
      this.receivedBytes += dataSize(event.data); this.updateDataTransferProgress();
      if (name === "control") this.handleDataChannelMessage(event.data);
      if (name === "interactive") this.handleInteractiveMessage(event.data);
      if (name === "bulk" && event.data instanceof ArrayBuffer) this.fileTransferManager?.handleSegment(event.data);
      if (name === "collaboration" && event.data instanceof ArrayBuffer) {
        for (const listener of this.collaborationListeners) listener(event.data);
      }
    };
    channel.onclose = () => {
      if (this.channels[name] !== channel) return;
      if (name === "collaboration") this.notifyCollaborationStatus(false);
      this.requestPeerRestart();
    };
    channel.onerror = () => {
      if (this.channels[name] !== channel) return;
      if (name === "collaboration") this.notifyCollaborationStatus(false);
      this.requestPeerRestart();
    };
  }

  /** Clears the current peer transport while retaining local capture tracks and application state. */
  private resetPeerForNegotiation(): void {
    this.negotiationReady = false;
    this.invalidateTransaction();
    this.connectedNotified = false;
    this.stopDataChannelLatencyProbe();
    this.closeDataChannels();
    this.mediaTransport.detachPeer();
    const peer = this.peer;
    this.peer = null;
    this.peerLocalSlotId = null;
    this.peerLocalSessionId = null;
    peer?.close();
    this.reportStatus({ p2pState: this.remoteParticipantJoined ? "negotiating" : "waiting", state: this.signalingState === "connected" ? "connected" : "reconnecting" });
    this.setStep("p2p", { state: "checking", detail: "Reconnecting peer-to-peer connection" });
    this.setStep("dataChannel", { channels: 0, state: "checking", detail: "Reconnecting data channels", transferred: this.dataTransfer() });
  }

  private cancelPeerRecovery(): void {
    if (this.recovery?.timer !== undefined) window.clearTimeout(this.recovery.timer);
    if (this.recovery?.deadline !== undefined) window.clearTimeout(this.recovery.deadline);
    this.recovery = null;
  }

  private requestPeerRestart(): void {
    if (this.closed || this.suspended || this.recovery || !this.remoteParticipantJoined) return;
    const recovery: PeerRecovery = { key: this.peerIdentityKey() };
    this.recovery = recovery;
    this.resetPeerForNegotiation();
    this.reportStatus({ detail: "Reconnecting peer-to-peer connection", p2pState: "recovering", state: "reconnecting" });
    this.schedulePeerRecovery(recovery);
  }

  private schedulePeerRecovery(recovery: PeerRecovery): void {
    if (this.recovery !== recovery || recovery.timer !== undefined || recovery.deadline !== undefined) return;
    // Do not rotate sessions while signaling cannot deliver the handshake.
    // Welcome/peer-reconnected will resume this same recovery attempt.
    if (this.closed || this.suspended || !this.remoteParticipantJoined || this.remoteSignalingDisconnected
      || this.signalingState !== "connected") return;
    const backoff = this.recoveryAttempt === 0 ? 0 : Math.min(30_000, 1_000 * 2 ** Math.min(this.recoveryAttempt - 1, 5));
    const delay = Math.max(backoff, this.initiator ? 0 : 1_000);
    recovery.timer = window.setTimeout(() => {
      recovery.timer = undefined;
      if (this.recovery !== recovery || this.closed || this.suspended) return;
      if (this.remoteSignalingDisconnected || this.signalingState !== "connected") return;
      this.recoveryAttempt += 1;
      recovery.deadline = window.setTimeout(() => {
        if (this.recovery !== recovery || this.closed || this.suspended) return;
        this.cancelPeerRecovery();
        this.requestPeerRestart();
      }, 30_000);
      this.openSocket(this.seatState === "expired" ? "new" : "restart-peer");
    }, delay);
  }

  private detectConnectionRoute = async (peer: RTCPeerConnection): Promise<void> => {
    try {
      const stats = await peer.getStats();
      for (const report of stats.values()) {
        if (report.type !== "candidate-pair" || report.state !== "succeeded" || (report.selected !== true && report.nominated !== true)) continue;
        const local = report.localCandidateId ? stats.get(report.localCandidateId) : undefined;
        const route: ConnectionRoute = local?.candidateType === "relay" ? "relay" : "direct";
        this.fileTransferManager?.setConnectionRoute(route); this.onConnectionRoute(route); return;
      }
    } catch { /* stats are optional */ }
  };

  private sendSignal(payload: SignalMessage["payload"]): boolean {
    if (this.seatState !== "confirmed"
      || this.signalingState !== "connected"
      || this.peerLocalSlotId !== this.slotId
      || this.peerLocalSessionId !== this.peerSessionId) return false;
    return this.sendSocket({ type: "signal", epoch: this.epoch, fromSlotId: this.slotId ?? undefined, peerSessionId: this.peerSessionId ?? undefined, payload });
  }

  private startHeartbeat(generation: number, protocol: SignalingHeartbeatProtocol): void {
    this.stopHeartbeat();
    const sendHeartbeat = () => {
      if (this.closed || this.suspended || generation !== this.socketGeneration || this.socket?.readyState !== WebSocket.OPEN) return;
      if (this.heartbeatStartedAt !== null) {
        this.heartbeatMisses += 1;
        if (this.heartbeatMisses >= MAX_SIGNALING_HEARTBEAT_MISSES) { this.socket?.close(4_001, "Signaling heartbeat timeout"); return; }
      }
      this.heartbeatStartedAt = performance.now();
      if (protocol === "auto-response-v3") {
        try {
          this.socket.send(SIGNALING_HEARTBEAT_REQUEST);
        } catch {
          this.socket.close(4_001, "Signaling heartbeat send failed");
        }
      } else {
        this.sendSocket({ type: "ping" });
      }
    };
    sendHeartbeat();
    this.heartbeatTimer = window.setInterval(sendHeartbeat, SIGNALING_HEARTBEAT_INTERVAL_MS);
  }

  private handleSignalingHeartbeatResponse(): void {
    if (this.heartbeatStartedAt === null) return;
    const latency = Math.round(performance.now() - this.heartbeatStartedAt);
    this.heartbeatStartedAt = null;
    this.heartbeatMisses = 0;
    this.setStep("websocket", { state: "active", detail: "Signaling socket connected", latency });
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) { window.clearInterval(this.heartbeatTimer); this.heartbeatTimer = undefined; }
    this.heartbeatStartedAt = null; this.heartbeatMisses = 0;
  }

  private scheduleSocketReconnect(mode: V2HelloMode, immediate = false): void {
    if (this.closed || this.suspended || this.reconnectTimer !== undefined || (this.seatState === "expired" && this.isP2PHealthy())) return;
    this.reconnectMode = mode;
    const base = immediate ? 0 : V2_RECONNECT_DELAYS[Math.min(this.reconnectAttempt++, V2_RECONNECT_DELAYS.length - 1)];
    const jitter = base ? Math.round(base * (Math.random() * 0.2 - 0.1)) : 0;
    const delay = Math.max(0, base + jitter);
    this.reportStatus({
      detail: "Reconnecting signaling socket",
      retryAfterMs: delay,
      signalingState: "reconnecting",
      state: this.isP2PHealthy() ? "connected" : "reconnecting",
    });
    this.reconnectTimer = window.setTimeout(() => { this.reconnectTimer = undefined; this.openSocket(this.reconnectMode); }, delay);
  }

  private scheduleReservedRetry(retryAfterMs?: number): void {
    if (this.closed || this.suspended || this.reconnectTimer !== undefined) return;
    const delay = Math.min(30_000, Math.max(250, Math.round(retryAfterMs ?? 1_000)));
    this.reconnectMode = this.resumeToken ? "resume-signaling" : "new";
    this.reconnectTimer = window.setTimeout(() => { this.reconnectTimer = undefined; this.openSocket(this.reconnectMode); }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) { window.clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }
  }

  private scheduleSeatLeaseExpiry(): void {
    if (!this.hasAdmittedSeat || this.closed || this.suspended) return;
    if (this.seatLeaseTimer !== undefined) return;
    this.seatLeaseTimer = window.setTimeout(() => {
      this.seatLeaseTimer = undefined;
      if (!this.hasAdmittedSeat || this.closed || this.suspended) return;
      this.hasAdmittedSeat = false;
      this.reportStatus({
        detail: "Room seat is awaiting server verification; preserving the current peer connection.",
        p2pState: this.currentP2PState(),
        seatState: "verification-required",
        state: this.isP2PHealthy() ? "connected" : "reconnecting",
      });
    }, ROOM_DISCONNECTED_LEASE_MS + SEAT_LEASE_LOCAL_GRACE_MS);
  }

  private clearSeatLeaseTimer(): void {
    if (this.seatLeaseTimer !== undefined) {
      window.clearTimeout(this.seatLeaseTimer);
      this.seatLeaseTimer = undefined;
    }
  }

  private sendSocket(message: object): boolean {
    const messageType = (message as { type?: unknown }).type;
    const leavingMessage = this.leaving && messageType === "leave";
    if (this.suspended || (this.closed && !leavingMessage) || this.socket?.readyState !== WebSocket.OPEN) return false;
    try { this.socket.send(JSON.stringify(message)); return true; } catch { return false; }
  }

  private handleDataChannelMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let message: DataChannelControlMessage;
    try { message = JSON.parse(data) as DataChannelControlMessage; } catch { return; }
    if (isChatFileCapabilitiesMessage(message)) {
      const newlySupported = this.chatFileSupportState !== "supported";
      this.setChatFileSupport("supported");
      if (newlySupported) this.sendDataChannelControl({ type: "chat-file-capabilities", version: 1, richFiles: true });
      return;
    }
    if (isChatReplyCapabilitiesMessage(message)) {
      const newlySupported = this.chatReplySupportState !== "supported";
      this.setChatReplySupport("supported");
      if (newlySupported) this.sendDataChannelControl({ type: "chat-reply-capabilities", version: 1, replies: true });
      return;
    }
    if (isChatCapabilitiesMessage(message)) {
      const newlySupported = this.chatImageSupportState !== "supported";
      this.setChatImageSupport("supported");
      // Reply once to a newly discovered peer; this also handles a peer whose
      // first announcement raced our control channel becoming usable.
      if (newlySupported) this.sendDataChannelControl({ type: "chat-capabilities", version: 1, richImages: true });
      return;
    }
    this.fileTransferManager?.handleControl(message as unknown as { type: string; [key: string]: unknown });
    if (this.mediaTransport.handleControlMessage(message)) return;

    if (isSharedPlaybackMessage(message)) {
      this.onSharedPlaybackMessage(message);
      return;
    }

    if (message.type === "chat-received" || message.type === "chat-read") {
      if (typeof message.id === "string" && message.id.length > 0 && message.id.length <= 128) this.onChatReceipt(message.id, message.type === "chat-read" ? "read" : "received");
      return;
    }
    if (message.type === "chat-typing") { this.onChatTyping(); return; }
    if (message.type === "zestsend-ping") { this.sendDataChannelControl({ id: message.id, type: "zestsend-pong" }); return; }
    const startedAt = this.dataChannelPingStartedAt;
    if (message.type !== "zestsend-pong" || startedAt === null || message.id !== String(startedAt)) return;
    this.dataChannelPingStartedAt = null;
    if (this.dataChannelPingTimeout !== undefined) { window.clearTimeout(this.dataChannelPingTimeout); this.dataChannelPingTimeout = undefined; }
    this.setStep("p2p", { state: "active", detail: "P2P connection established", latency: Math.round(performance.now() - startedAt) });
  }

  private handleInteractiveMessage(data: unknown): void {
    if (typeof data !== "string" || new TextEncoder().encode(data).byteLength > CHAT_MESSAGE_MAX_BYTES) return;
    try {
      const message = JSON.parse(data) as unknown;
      if (!isInteractiveMessage(message)) return;
      if (message.type === "chat-rich") {
        if (message.images.length > 0 || message.version === 1) this.setChatImageSupport("supported");
        if (message.reply) this.setChatReplySupport("supported");
        if (message.version === 3) this.setChatFileSupport("supported");
      }
      this.sendDataChannelControl({ id: message.id, type: "chat-received" });
      if (this.receivedChatScopes.has(message.id)) return;
      this.receivedChatScopes.set(message.id, this.chatReceiptScope());
      this.onInteractiveMessage(message);
    } catch { /* malformed application messages are ignored */ }
  }

  private startDataChannelLatencyProbe(): void {
    this.stopDataChannelLatencyProbe(); this.measureDataChannelLatency();
    this.dataChannelPingTimer = window.setInterval(() => this.measureDataChannelLatency(), 5_000);
  }
  private stopDataChannelLatencyProbe(): void {
    if (this.dataChannelPingTimer !== undefined) { window.clearInterval(this.dataChannelPingTimer); this.dataChannelPingTimer = undefined; }
    if (this.dataChannelPingTimeout !== undefined) { window.clearTimeout(this.dataChannelPingTimeout); this.dataChannelPingTimeout = undefined; }
    this.dataChannelPingStartedAt = null;
  }
  private measureDataChannelLatency(): void {
    if (this.closed || this.dataChannelPingStartedAt !== null || this.channels.control?.readyState !== "open") return;
    const startedAt = performance.now(); this.dataChannelPingStartedAt = startedAt;
    this.sendDataChannelControl({ id: String(startedAt), type: "zestsend-ping" });
    this.dataChannelPingTimeout = window.setTimeout(() => { this.dataChannelPingStartedAt = null; this.dataChannelPingTimeout = undefined; }, 5_000);
  }
  private sendDataChannelControl(message: DataChannelControlMessage): void { this.sendOnChannel("control", JSON.stringify(message)); }

  private chatReceiptScope(): string | null {
    // Signaling can rotate peer-session IDs and the resume token while both seats stay the same.
    return this.slotId && this.remoteSlotId ? JSON.stringify([this.slotId, this.remoteSlotId]) : null;
  }

  private loadReadReceipts(scope: string): void {
    if (this.readReceiptScope === scope) return;
    this.readReceiptScope = scope;
    this.readReceiptIds.clear();
    try {
      const stored = window.sessionStorage.getItem(readReceiptStorageKey(this.roomId));
      if (!stored) return;
      const saved = JSON.parse(stored) as { scope?: unknown; ids?: unknown } | null;
      if (saved?.scope !== scope || !Array.isArray(saved.ids)) return;
      for (const id of saved.ids.slice(-CHAT_READ_RECEIPT_LIMIT)) {
        if (typeof id === "string" && id.length > 0 && id.length <= 128) this.readReceiptIds.add(id);
      }
    } catch {
      // Storage is optional; the current connection can still replay receipts from memory.
    }
  }

  markChatMessageRead(id: string): boolean {
    const scope = this.chatReceiptScope();
    if (this.closed || this.suspended || !scope || this.receivedChatScopes.get(id) !== scope) return false;
    this.loadReadReceipts(scope);
    if (!this.readReceiptIds.has(id)) {
      this.readReceiptIds.add(id);
      if (this.readReceiptIds.size > CHAT_READ_RECEIPT_LIMIT) {
        const oldest = this.readReceiptIds.values().next();
        if (!oldest.done) this.readReceiptIds.delete(oldest.value);
      }
      // Persist before sending: the channel can accept the send and still lose it on teardown.
      try {
        window.sessionStorage.setItem(readReceiptStorageKey(this.roomId), JSON.stringify({ scope, ids: [...this.readReceiptIds] }));
      } catch {
        // Keep the receipt in memory when storage is unavailable.
      }
    }
    return this.sendOnChannel("control", JSON.stringify({ id, type: "chat-read" satisfies ChatReceiptMessage["type"] }));
  }

  private flushReadReceipts(): void {
    const scope = this.chatReceiptScope();
    if (!scope) return;
    this.loadReadReceipts(scope);
    for (const id of this.readReceiptIds) {
      this.sendOnChannel("control", JSON.stringify({ id, type: "chat-read" satisfies ChatReceiptMessage["type"] }));
    }
  }
  sendChatTyping(): boolean { return this.sendOnChannel("control", JSON.stringify({ type: "chat-typing" satisfies ChatTypingMessage["type"] })); }
  private openDataChannelCount(): number { return DATA_CHANNEL_NAMES.filter((name) => this.channels[name]?.readyState === "open").length; }
  private updateDataChannelProgress(): void {
    const channels = this.openDataChannelCount();
    this.setStep("dataChannel", { channels, detail: channels === DATA_CHANNEL_COUNT ? "Data channels ready" : "Opening data channels", state: channels === DATA_CHANNEL_COUNT ? "active" : "checking", transferred: this.dataTransfer() });
  }
  private updateDataTransferProgress(): void { this.setStep("dataChannel", { ...this.progress.dataChannel, transferred: this.dataTransfer() }); }
  private dataTransfer(): { received: number; sent: number } {
    const traffic = this.mediaTransport.traffic; return { received: this.receivedBytes + traffic.received, sent: this.sentBytes + traffic.sent };
  }
  private closeDataChannels(): void {
    const collaborationWasReady = this.collaborationReady;
    // Capability listeners can synchronously retry pending chat messages.
    // Revoke every channel before notifying them, so teardown cannot send
    // through a still-open channel owned by the previous peer.
    const detachedChannels = DATA_CHANNEL_NAMES.map((name) => {
      const channel = this.channels[name];
      this.channels[name] = null;
      return channel;
    });
    for (const channel of detachedChannels) {
      if (!channel) continue;
      channel.onclose = null; channel.onerror = null; channel.onopen = null; channel.onmessage = null;
      try { channel.close(); } catch { /* already closed */ }
    }
    this.setChatImageSupport("unknown");
    this.setChatReplySupport("unknown");
    this.setChatFileSupport("unknown");
    if (collaborationWasReady) this.notifyCollaborationStatus(false);
  }
  private notifyCollaborationStatus(ready: boolean): void {
    for (const listener of this.collaborationStatusListeners) listener(ready);
  }
  private setStep(step: keyof ConnectionProgress, value: ConnectionStep): void { this.progress = { ...this.progress, [step]: value }; this.onProgress(this.progress); }
  private fail(message: string): void { if (this.closed || this.suspended) return; this.setStep("p2p", { state: "error", detail: message }); this.onError(message); }
}
