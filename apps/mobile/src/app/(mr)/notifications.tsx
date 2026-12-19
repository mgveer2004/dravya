import { NotificationsView } from "../../components/notifications-view";

/** System alerts, opened from the Home bell as a Stack screen (Back returns to the tab it was opened from). */
export default function MrNotifications() {
  return <NotificationsView showBack title="Alerts" />;
}
