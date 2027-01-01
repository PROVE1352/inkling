import type { MessageKey } from './en'
import core from './ko/core'
import authAdmin from './ko/auth-admin'
import pages from './ko/pages'
import graphCanvas from './ko/graph-canvas'
import shell from './ko/shell'
import editor from './ko/editor'
import lib from './ko/lib'
import collection from './ko/collection'
import templates from './ko/templates'
import rowTemplates from './ko/row-templates'
import workspaceAdmin from './ko/workspace-admin'
import notifications from './ko/notifications'
import largePages from './ko/large-pages'
import split from './ko/split'
import shareLinks from './ko/share-links'
import webhooks from './ko/webhooks'
import pagePicker from './ko/page-picker'
import slack from './ko/slack'
import apiTokens from './ko/api-tokens'
import adminStatus from './ko/admin-status'
import serverSettings from './ko/server-settings'
import pageAccess from './ko/page-access'
import roles from './ko/roles'
import shortcuts from './ko/shortcuts'
import later from './ko/later'
import suggestions from './ko/suggestions'
import revert from './ko/revert'
import charts from './ko/charts'
import pageWorkspace from './ko/page-workspace'
import forms from './ko/forms'
import connect from './ko/connect'
import teamAgents from './ko/team-agents'
import agentBoard from './ko/agent-board'
import mcpSetup from './ko/mcp-setup'
import connectAi from './ko/connect-ai'
import dbView from './ko/db-view'
import newDatabase from './ko/new-database'
import votes from './ko/votes'
import files from './ko/files'
import questions from './ko/questions'
import diagramsLinks from './ko/diagrams-links'
import oauthCimd from './ko/oauth-cimd'
import clip from './ko/clip'
import push from './ko/push'
import automations from './ko/automations'
import offline from './ko/offline'
import quickNote from './ko/quick-note'
import workspaceGroups from './ko/workspace-groups'
import integration018 from './ko/integration-018'
import publicView from './ko/public-view'
import publicCharts from './ko/public-charts'
import onboarding from './ko/onboarding'
import imageViewer from './ko/image-viewer'
import columns from './ko/columns'
import pdfPreview from './ko/pdf-preview'
import limits from './ko/limits'
import legal from './ko/legal'
import accountLifecycle from './ko/account-lifecycle'
import agentView from './ko/agent-view'
import agentInclusion from './ko/agent-inclusion'
import aiAccess from './ko/ai-access'
import sidebarOrder from './ko/sidebar-order'
import rowHistory from './ko/row-history'
import editorMenus from './ko/editor-menus'
import ui from './ko/ui'
import lists from './ko/lists'

// Korean dictionary. Missing keys fall back to English (see i18n/index.ts).
export const ko: Partial<Record<MessageKey, string>> = {
  ...core,
  ...authAdmin,
  ...pages,
  ...graphCanvas,
  ...shell,
  ...editor,
  ...lib,
  ...collection,
  ...templates,
  ...rowTemplates,
  ...workspaceAdmin,
  ...notifications,
  ...largePages,
  ...split,
  ...shareLinks,
  ...webhooks,
  ...pagePicker,
  ...slack,
  ...apiTokens,
  ...adminStatus,
  ...serverSettings,
  ...pageAccess,
  ...roles,
  ...shortcuts,
  ...later,
  ...suggestions,
  ...revert,
  ...charts,
  ...pageWorkspace,
  ...forms,
  ...connect,
  ...teamAgents,
  ...agentBoard,
  ...mcpSetup,
  ...connectAi,
  ...dbView,
  ...newDatabase,
  ...votes,
  ...files,
  ...questions,
  ...diagramsLinks,
  ...oauthCimd,
  ...clip,
  ...push,
  ...automations,
  ...offline,
  ...quickNote,
  ...workspaceGroups,
  ...integration018,
  ...publicView,
  ...publicCharts,
  ...onboarding,
  ...imageViewer,
  ...columns,
  ...pdfPreview,
  ...limits,
  ...legal,
  ...accountLifecycle,
  ...agentView,
  ...agentInclusion,
  ...aiAccess,
  ...sidebarOrder,
  ...rowHistory,
  ...editorMenus,
  ...ui,
  ...lists,
}
