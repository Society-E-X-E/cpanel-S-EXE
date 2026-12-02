import ProjectPage from "../../../components/ProjectPage";

export default async function ProjectRoute({ params }) {
  const { id } = await params;
  return <ProjectPage projectId={id} tab="documents" />;
}
