output "static_web_app_hostname" {
  value = azurerm_static_web_app.dashboard.default_host_name
}
output "static_web_app_name" {
  value = azurerm_static_web_app.dashboard.name
}
output "function_app_name" {
  value = var.create_scheduler ? azurerm_linux_function_app.scheduler[0].name : null
}
output "manual_run_url" {
  value       = var.create_scheduler ? format("https://%s/api/run", azurerm_linux_function_app.scheduler[0].default_hostname) : null
  description = "Use POST with an Azure Functions key, never from the public dashboard."
}

output "resource_group_name" {
  value = azurerm_resource_group.main.name
}
