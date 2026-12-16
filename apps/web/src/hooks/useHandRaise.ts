import { useEffect, useState, useCallback } from "react";
import { useRoomContext, useLocalParticipant } from "@livekit/components-react";
import { Room, RoomEvent, Participant } from "livekit-client";

type HandState = { isRaised: boolean; raisedAt: string };

interface RoomHandStore {
  hands: Record<string, HandState>;
  listeners: Set<() => void>;
  dataListenerAttached: boolean;
}

const roomHandStores = new WeakMap<Room, RoomHandStore>();

function getRoomHandStore(room: Room): RoomHandStore {
  let store = roomHandStores.get(room);
  if (!store) {
    store = {
      hands: {},
      listeners: new Set(),
      dataListenerAttached: false,
    };
    roomHandStores.set(room, store);
  }
  return store;
}

function updateRoomHandState(
  room: Room,
  identity: string,
  state: HandState,
) {
  const store = getRoomHandStore(room);
  store.hands = {
    ...store.hands,
    [identity]: state,
  };
  store.listeners.forEach((listener) => listener());
}

export function useHandRaise() {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const [version, setVersion] = useState(0);

  // Đăng ký lắng nghe store dùng chung theo Room (đồng bộ optimistic tức thì giữa Toolbar, Tile và ParticipantList)
  useEffect(() => {
    if (!room) return;
    const store = getRoomHandStore(room);

    const onStoreChange = () => setVersion((v) => v + 1);
    store.listeners.add(onStoreChange);

    if (!store.dataListenerAttached) {
      store.dataListenerAttached = true;
      const handleDataReceived = (payload: Uint8Array) => {
        try {
          const data = JSON.parse(new TextDecoder().decode(payload));
          if (data.type === "HAND_TOGGLE" && data.identity) {
            updateRoomHandState(room, data.identity, {
              isRaised: Boolean(data.isRaised),
              raisedAt: data.raisedAt || "0",
            });
          }
        } catch {}
      };
      room.on(RoomEvent.DataReceived, handleDataReceived);
    }

    return () => {
      store.listeners.delete(onStoreChange);
    };
  }, [room]);

  // Hợp nhất trạng thái (Ưu tiên state cục bộ/UDP tức thì, fallback về Attributes)
  const getHandState = useCallback(
    (p: Participant) => {
      if (room) {
        const instant = getRoomHandStore(room).hands[p.identity];
        if (instant !== undefined) return instant;
      }
      return {
        isRaised: p.attributes?.handRaised === "true",
        raisedAt: p.attributes?.raisedAt || "0",
      };
    },
    [room, version],
  );

  const toggleHandRaise = async () => {
    if (!localParticipant || !room) return;

    const prevState = getHandState(localParticipant);
    const newRaisedState = !prevState.isRaised;
    const raisedAt = newRaisedState ? Date.now().toString() : "0";

    // Cập nhật trạng thái cục bộ tức thì (Optimistic UI) cho toàn bộ component đang dùng useHandRaise
    updateRoomHandState(room, localParticipant.identity, {
      isRaised: newRaisedState,
      raisedAt,
    });

    try {
      // Phát tín hiệu tức thời cho người khác
      const payload = JSON.stringify({
        type: "HAND_TOGGLE",
        identity: localParticipant.identity,
        isRaised: newRaisedState,
        raisedAt,
      });
      await localParticipant.publishData(new TextEncoder().encode(payload), {
        reliable: true,
      });

      // Cập nhật attribute để đảm bảo nhất quán dữ liệu (cho người vào sau)
      if (newRaisedState) {
        await localParticipant.setAttributes({ handRaised: "true", raisedAt });
      } else {
        await localParticipant.setAttributes({ handRaised: "", raisedAt: "" });
      }
    } catch (error) {
      console.error("Lỗi khi giơ tay:", error);
      // Rollback UI nếu bị lỗi (rớt mạng...)
      updateRoomHandState(room, localParticipant.identity, prevState);
    }
  };

  return {
    isLocalHandRaised: localParticipant
      ? getHandState(localParticipant).isRaised
      : false,
    toggleHandRaise,
    getHandState,
  };
}
