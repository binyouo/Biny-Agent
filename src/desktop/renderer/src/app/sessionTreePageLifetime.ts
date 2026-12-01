import type { DesktopSessionSummary, DesktopSessionTreePage } from "../../../protocol.js";

export interface LoadedSessionTreePage extends DesktopSessionTreePage {
  resetSessionIds?: string[];
}

interface CatalogRefresh {
  read(sessionIds: string[]): Promise<DesktopSessionTreePage>;
  publish(snapshot: DesktopSessionTreePage): void;
  sessionIds: Set<string>;
  onError(error: unknown): void;
  running: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface CatalogProject {
  publication: object;
  refresh?: CatalogRefresh;
}

const CATALOG_REFRESH_DELAY_MS = 260;

export function createSessionTreePageLifetime() {
  let lifetime = {};
  const projects = new Map<string, object>();
  const pages = new Map<string, Map<string, object>>();
  const parents = new Map<string, Map<string, string | undefined>>();
  const catalogProjects = new Map<string, CatalogProject>();
  const cancelCatalogRefresh = (project: CatalogProject): void => {
    if (project.refresh?.timer !== undefined) clearTimeout(project.refresh.timer);
    project.refresh = undefined;
  };
  const scheduleCatalogRefresh = (projectId: string, project: CatalogProject, refresh: CatalogRefresh): void => {
    if (refresh.running) return;
    if (refresh.timer !== undefined) clearTimeout(refresh.timer);
    refresh.timer = setTimeout(() => {
      refresh.timer = undefined;
      const ownsRequest = (): boolean => catalogProjects.get(projectId) === project && project.refresh === refresh;
      if (!ownsRequest()) return;
      refresh.running = true;
      const publication = project.publication;
      void (async () => {
        let snapshot: DesktopSessionTreePage;
        try {
          snapshot = await refresh.read([...new Set([...(parents.get(projectId)?.keys() ?? []), ...refresh.sessionIds])]);
        } catch (error) {
          if (!ownsRequest()) return;
          refresh.running = false;
          if (project.publication !== publication) {
            scheduleCatalogRefresh(projectId, project, refresh);
          } else {
            project.refresh = undefined;
            refresh.onError(error);
          }
          return;
        }
        if (!ownsRequest()) return;
        refresh.running = false;
        if (project.publication !== publication) {
          scheduleCatalogRefresh(projectId, project, refresh);
          return;
        }
        project.refresh = undefined;
        try { refresh.publish(snapshot); }
        catch (error) { refresh.onError(error); }
      })();
    }, CATALOG_REFRESH_DELAY_MS);
  };
  const acceptCatalog = (projectId: string): void => {
    const project = catalogProjects.get(projectId) ?? { publication: {} };
    catalogProjects.set(projectId, project);
    project.publication = {};
    if (project.refresh) scheduleCatalogRefresh(projectId, project, project.refresh);
  };
  const observe = (projectId: string, sessions: readonly DesktopSessionSummary[]): void => {
    const links = parents.get(projectId) ?? new Map<string, string | undefined>();
    for (const session of sessions) {
      if (session.projectId === projectId) links.set(session.id, session.parentSessionId);
    }
    parents.set(projectId, links);
    acceptCatalog(projectId);
  };
  return {
    observe,
    loadedSessionIds(projectId: string): string[] { return [...(parents.get(projectId)?.keys() ?? [])]; },
    captureCatalogProject(projectId: string): () => boolean {
      const project = catalogProjects.get(projectId);
      return () => project !== undefined && catalogProjects.get(projectId) === project;
    },
    captureCatalogPublication(projectId: string): () => boolean {
      const project = catalogProjects.get(projectId);
      const publication = project?.publication;
      return () => project !== undefined && catalogProjects.get(projectId) === project && project.publication === publication;
    },
    refreshCatalog(
      projectId: string,
      read: CatalogRefresh["read"],
      publish: CatalogRefresh["publish"],
      onError: CatalogRefresh["onError"],
      sessionId?: string
    ): void {
      const project = catalogProjects.get(projectId);
      if (!project) return;
      project.publication = {};
      const refresh = project.refresh ?? { read, publish, onError, sessionIds: new Set<string>(), running: false };
      if (sessionId !== undefined) refresh.sessionIds.add(sessionId);
      refresh.onError = onError;
      project.refresh = refresh;
      scheduleCatalogRefresh(projectId, project, refresh);
    },
    capture(projectId: string, parentSessionId?: string): () => boolean {
      const capturedLifetime = lifetime;
      const project = projects.get(projectId);
      const page = parentSessionId === undefined ? undefined : pages.get(projectId)?.get(parentSessionId);
      return () => capturedLifetime === lifetime && project === projects.get(projectId)
        && page === (parentSessionId === undefined ? undefined : pages.get(projectId)?.get(parentSessionId));
    },
    removeProject(projectId: string): void {
      const catalog = catalogProjects.get(projectId);
      if (catalog) cancelCatalogRefresh(catalog);
      catalogProjects.delete(projectId);
      projects.set(projectId, {});
      pages.delete(projectId);
      parents.delete(projectId);
    },
    replaceProject(projectId: string, sessions: readonly DesktopSessionSummary[]): void {
      projects.set(projectId, {});
      pages.delete(projectId);
      parents.delete(projectId);
      observe(projectId, sessions);
    },
    replaceAll(sessions: readonly DesktopSessionSummary[] = [], projectIds?: readonly string[]): void {
      const retained = new Set(projectIds ?? sessions.map(session => session.projectId));
      for (const [projectId, project] of catalogProjects) {
        if (retained.has(projectId)) continue;
        cancelCatalogRefresh(project);
        catalogProjects.delete(projectId);
      }
      for (const projectId of retained) acceptCatalog(projectId);
      lifetime = {};
      projects.clear();
      pages.clear();
      parents.clear();
      for (const session of sessions) observe(session.projectId, [session]);
    },
    restart(
      projectId: string,
      parentSessionId: string,
      firstPage: readonly DesktopSessionSummary[],
      pinnedSessions: readonly DesktopSessionSummary[] = []
    ): string[] {
      const links = parents.get(projectId) ?? new Map<string, string | undefined>();
      const children = new Map<string, string[]>();
      for (const [id, parent] of links) {
        if (parent === undefined) continue;
        const siblings = children.get(parent) ?? [];
        siblings.push(id);
        children.set(parent, siblings);
      }
      const descendants = new Set<string>();
      const queue = [parentSessionId];
      for (let index = 0; index < queue.length; index += 1) {
        for (const id of children.get(queue[index]!) ?? []) {
          if (id === parentSessionId || descendants.has(id)) continue;
          descendants.add(id);
          queue.push(id);
        }
      }
      for (const session of firstPage) descendants.add(session.id);
      const pageLifetimes = pages.get(projectId) ?? new Map<string, object>();
      for (const id of [parentSessionId, ...descendants]) pageLifetimes.set(id, {});
      pages.set(projectId, pageLifetimes);
      const pinnedAncestors = new Set<string>();
      for (const session of pinnedSessions) {
        let id: string | undefined = session.id;
        while (id !== undefined && descendants.has(id) && !pinnedAncestors.has(id)) {
          pinnedAncestors.add(id);
          id = links.get(id);
        }
      }
      for (const id of descendants) if (!pinnedAncestors.has(id)) links.delete(id);
      parents.set(projectId, links);
      observe(projectId, firstPage);
      return [...descendants];
    }
  };
}
