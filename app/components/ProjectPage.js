"use client";

import ProjectFrame from "./project/ProjectFrame";
import OverviewTab from "./project/OverviewTab";
import DocumentsTab from "./project/DocumentsTab";
import NotesTab from "./project/NotesTab";
import MessagesTab from "./project/MessagesTab";
import CatalogTab from "./project/CatalogTab";
import SettingsTab from "./project/SettingsTab";
import WhatsAppTab from "./project/WhatsAppTab";

const TABS = {
  overview: OverviewTab,
  documents: DocumentsTab,
  notes: NotesTab,
  messages: MessagesTab,
  catalog: CatalogTab,
  settings: SettingsTab,
  whatsapp: WhatsAppTab,
};

export default function ProjectPage({ projectId, tab = "overview" }) {
  const Tab = TABS[tab] || OverviewTab;
  return (
    <ProjectFrame projectId={projectId} tab={tab}>
      {({ user, project }) => <Tab key={`${projectId}-${tab}`} projectId={projectId} user={user} project={project} />}
    </ProjectFrame>
  );
}
