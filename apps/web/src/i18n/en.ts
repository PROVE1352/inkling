import core from './en/core'
import authAdmin from './en/auth-admin'
import pages from './en/pages'
import graphCanvas from './en/graph-canvas'
import shell from './en/shell'
import editor from './en/editor'
import lib from './en/lib'
import collection from './en/collection'
import templates from './en/templates'
import rowTemplates from './en/row-templates'
import workspaceAdmin from './en/workspace-admin'
import notifications from './en/notifications'
import largePages from './en/large-pages'
import split from './en/split'
import shareLinks from './en/share-links'
import webhooks from './en/webhooks'
import pagePicker from './en/page-picker'
import slack from './en/slack'
import apiTokens from './en/api-tokens'
import adminStatus from './en/admin-status'
import serverSettings from './en/server-settings'
import pageAccess from './en/page-access'
import roles from './en/roles'
import shortcuts from './en/shortcuts'
import later from './en/later'
import suggestions from './en/suggestions'
import revert from './en/revert'
import charts from './en/charts'
import pageWorkspace from './en/page-workspace'
import forms from './en/forms'
import connect from './en/connect'
import teamAgents from './en/team-agents'
import agentBoard from './en/agent-board'
import mcpSetup from './en/mcp-setup'
import connectAi from './en/connect-ai'
import dbView from './en/db-view'
import newDatabase from './en/new-database'
import votes from './en/votes'
import files from './en/files'
import questions from './en/questions'
import diagramsLinks from './en/diagrams-links'
import oauthCimd from './en/oauth-cimd'
import clip from './en/clip'
import push from './en/push'
import automations from './en/automations'
import offline from './en/offline'
import quickNote from './en/quick-note'
import workspaceGroups from './en/workspace-groups'
import integration018 from './en/integration-018'
import publicView from './en/public-view'
import publicCharts from './en/public-charts'
import onboarding from './en/onboarding'
import imageViewer from './en/image-viewer'
import columns from './en/columns'
import pdfPreview from './en/pdf-preview'
import limits from './en/limits'
import legal from './en/legal'
import accountLifecycle from './en/account-lifecycle'
import agentView from './en/agent-view'
import agentInclusion from './en/agent-inclusion'
import aiAccess from './en/ai-access'
import sidebarOrder from './en/sidebar-order'
import rowHistory from './en/row-history'
import editorMenus from './en/editor-menus'
import ui from './en/ui'
import lists from './en/lists'

// English dictionary — the source of truth for every key. Each area file is owned by one part of
// the UI; keys are 'screen.key' and must be unique across files.
export const en = {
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

export type MessageKey = keyof typeof en
