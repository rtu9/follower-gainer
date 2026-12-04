terraform {
  required_version = ">= 1.6.0"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}
}

data "azurerm_resource_group" "target" {
  name = var.resource_group_name
}

resource "azurerm_storage_account" "timer" {
  name                            = var.storage_account_name
  resource_group_name             = data.azurerm_resource_group.target.name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
}

resource "azurerm_service_plan" "timer" {
  name                = "${var.function_app_name}-plan"
  resource_group_name = data.azurerm_resource_group.target.name
  location            = var.location
  os_type             = "Linux"
  sku_name            = "Y1"
}

resource "azurerm_linux_function_app" "timer" {
  name                        = var.function_app_name
  resource_group_name         = data.azurerm_resource_group.target.name
  location                    = var.location
  service_plan_id             = azurerm_service_plan.timer.id
  storage_account_name        = azurerm_storage_account.timer.name
  storage_account_access_key  = azurerm_storage_account.timer.primary_access_key
  https_only                  = true
  functions_extension_version = "~4"

  site_config {
    ftps_state = "Disabled"
    application_stack {
      node_version = "22"
    }
  }

  app_settings = {
    APP_ENV                   = "production"
    PUBLISH_MODE              = "live"
    TENANT_PUBLISHING_ONLY    = "true"
    TENANT_PUBLISHING_ENABLED = "false"
    SYNDICATION_ENABLED       = "false"
    TENANT_TIMER_SCHEDULE     = var.schedule
  }

  # Preserve settings installed through the release operator's secret store.
  lifecycle {
    ignore_changes = [app_settings]
  }
}

output "function_app_name" {
  value = azurerm_linux_function_app.timer.name
}
