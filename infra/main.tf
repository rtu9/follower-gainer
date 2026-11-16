terraform {
  required_version = ">= 1.6.0"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}
provider "azurerm" {
  features {}
}
resource "random_string" "suffix" {
  length  = 6
  lower   = true
  upper   = false
  numeric = true
  special = false
}
resource "azurerm_resource_group" "main" {
  name     = var.resource_group_name
  location = var.location
  tags     = { project = "follower-gainer", environment = "experiment" }
}
resource "azurerm_static_web_app" "dashboard" {
  name                = format("%s-web-%s", var.name_prefix, random_string.suffix.result)
  resource_group_name = azurerm_resource_group.main.name
  location            = var.location
  sku_tier            = "Free"
  sku_size            = "Free"
  tags                = { project = "follower-gainer" }
}
# A timer requires a separate Function App and host Azure Storage.
# These are runtime infrastructure, not an application database.
resource "azurerm_storage_account" "functions" {
  count                            = var.create_scheduler ? 1 : 0
  name                             = format("%s%s", substr(replace(lower(var.name_prefix), "-", ""), 0, 17), random_string.suffix.result)
  resource_group_name              = azurerm_resource_group.main.name
  location                         = azurerm_resource_group.main.location
  account_tier                     = "Standard"
  account_replication_type         = "LRS"
  min_tls_version                  = "TLS1_2"
  allow_nested_items_to_be_public  = false
  tags                             = { project = "follower-gainer" }
}
resource "azurerm_service_plan" "functions" {
  count               = var.create_scheduler ? 1 : 0
  name                = format("%s-plan-%s", var.name_prefix, random_string.suffix.result)
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  os_type             = "Linux"
  sku_name            = "Y1"
  tags                = { project = "follower-gainer" }
}
resource "azurerm_linux_function_app" "scheduler" {
  count                      = var.create_scheduler ? 1 : 0
  name                       = format("%s-functions-%s", var.name_prefix, random_string.suffix.result)
  resource_group_name        = azurerm_resource_group.main.name
  location                   = azurerm_resource_group.main.location
  service_plan_id            = azurerm_service_plan.functions[0].id
  storage_account_name       = azurerm_storage_account.functions[0].name
  storage_account_access_key = azurerm_storage_account.functions[0].primary_access_key
  https_only                 = true

  site_config {
    application_stack {
      node_version = "22"
    }
  }
  app_settings = {
    FUNCTIONS_WORKER_RUNTIME = "node"
    RUN_SCHEDULE            = var.run_schedule
    PUBLISH_MODE            = "dry-run"
    ENABLE_LIVE_POSTING     = "false"
    SOCIAL_ACCOUNTS_JSON    = "[]"
    LLM_ENABLED             = "false"
    TREND_MAX_AGE_HOURS     = "168"
    MAX_POSTS_PER_RUN       = "5"
  }
  # Credentials are set through Function App settings AFTER provisioning, never Terraform variables/state.
  lifecycle {
    ignore_changes = [app_settings]
  }
  tags = { project = "follower-gainer" }
}
