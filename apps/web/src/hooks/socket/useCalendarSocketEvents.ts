import { useEffect } from "react";
import { useDispatch, useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import { useCalendarCacheManager } from "../useCalendarCacheManager";
import { CalendarEvent } from "@/components/calendar/types";
import { calendarApi } from "@/lib/redux/api/calendarApi";
import { notificationsApi } from "@/lib/redux/api/notificationsApi";
import { AppDispatch, RootState } from "@/lib/redux/store";

export function useCalendarSocketEvents(options?: {
  onEventCreated?: (event: CalendarEvent) => void;
  onEventUpdated?: (data: any) => void;
  onEventDeleted?: (data: any) => void;
}) {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const { addEventToCache, updateEventInCache, deleteEventFromCache } =
    useCalendarCacheManager();

  useEffect(() => {
    if (!socket) return;

    const handleCreated = (event: CalendarEvent) => {
      addEventToCache(event);
      options?.onEventCreated?.(event);
    };

    const handleUpdated = (data: {
      eventId: string;
      updateType?: "single" | "all" | "restore";
      occurrenceDate?: string;
      event?: CalendarEvent;
    }) => {
      updateEventInCache(data);
      if (data?.eventId) {
        dispatch(
          calendarApi.util.invalidateTags([
            { type: "CalendarRsvp", id: data.eventId },
          ]),
        );
      }
      options?.onEventUpdated?.(data);
    };

    const handleDeleted = (data: {
      eventId: string;
      deleteType?: "single" | "all";
      occurrenceDate?: string;
    }) => {
      deleteEventFromCache(data);
      if (data?.eventId) {
        dispatch(
          calendarApi.util.invalidateTags([
            { type: "CalendarRsvp", id: data.eventId },
          ]),
        );
      }
      options?.onEventDeleted?.(data);
    };

    const handleRsvpUpdated = (data: {
      eventId: string;
      userId?: string;
      status?: string;
    }) => {
      if (!data?.eventId) return;

      dispatch(
        calendarApi.util.invalidateTags([
          { type: "CalendarRsvp", id: data.eventId },
        ]),
      );

      // Đồng bộ trạng thái rsvpStatus trong cache thông báo nếu user phản hồi từ thiết bị khác
      if (data.status === "ACCEPTED" || data.status === "DECLINED") {
        const state = store.getState() as any;
        const queries = state.api?.queries || {};

        Object.values(queries).forEach((q: any) => {
          if (q?.endpointName === "getNotifications" && q?.originalArgs) {
            dispatch(
              notificationsApi.util.updateQueryData(
                "getNotifications",
                q.originalArgs,
                (draft) => {
                  draft.items.forEach((item) => {
                    if (
                      item.type === "CALENDAR_INVITE" &&
                      (item.referenceId === data.eventId ||
                        item.metadata?.eventId === data.eventId)
                    ) {
                      item.metadata = {
                        ...(item.metadata || {}),
                        rsvpStatus: data.status,
                      };
                      item.isRead = true;
                    }
                  });
                },
              ),
            );
          }
        });
      }
    };

    socket.on("calendar_event_created", handleCreated);
    socket.on("channel_calendar_event_created", handleCreated);
    socket.on("calendar_event_updated", handleUpdated);
    socket.on("calendar_event_deleted", handleDeleted);
    socket.on("rsvp_updated", handleRsvpUpdated);

    return () => {
      socket.off("calendar_event_created", handleCreated);
      socket.off("channel_calendar_event_created", handleCreated);
      socket.off("calendar_event_updated", handleUpdated);
      socket.off("calendar_event_deleted", handleDeleted);
      socket.off("rsvp_updated", handleRsvpUpdated);
    };
  }, [
    socket,
    dispatch,
    store,
    addEventToCache,
    updateEventInCache,
    deleteEventFromCache,
    options,
  ]);

  return {
    addEventToCache,
    updateEventInCache,
    deleteEventFromCache,
  };
}
