mock_provider "azurerm" {}

run "plan_disabled_consumption_timer" {
  command = plan

  variables {
    resource_group_name  = "candidate-test-rg"
    location             = "centralindia"
    function_app_name    = "candidate-test-timer"
    storage_account_name = "candidatetesttimer"
    schedule             = "0 */5 * * * *"
  }

  assert {
    condition     = azurerm_service_plan.timer.sku_name == "Y1"
    error_message = "The scheduler must use consumption hosting."
  }
  assert {
    condition     = azurerm_linux_function_app.timer.app_settings["TENANT_PUBLISHING_ENABLED"] == "false"
    error_message = "Provisioning alone must not enable publishing."
  }
  assert {
    condition     = azurerm_linux_function_app.timer.app_settings["SYNDICATION_ENABLED"] == "false"
    error_message = "Provisioning alone must not enable syndication."
  }
  assert {
    condition     = azurerm_linux_function_app.timer.app_settings["TENANT_TIMER_SCHEDULE"] == var.schedule
    error_message = "The scheduler must use the supplied cadence."
  }
}
