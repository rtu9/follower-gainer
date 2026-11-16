variable "resource_group_name" {
  type        = string
  description = "Azure resource group for this experiment."
  default     = "rg-follower-gainer"
}
variable "location" {
  type        = string
  description = "Azure location supporting Static Web Apps and Functions."
  default     = "eastus2"
}
variable "name_prefix" {
  type        = string
  description = "Use lowercase letters and hyphens; keep short enough for Azure naming rules."
  default     = "follower-gainer"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,17}$", var.name_prefix))
    error_message = "name_prefix must be 3-18 lowercase letters, numbers, or hyphens, beginning with a letter."
  }
}
variable "create_scheduler" {
  type        = bool
  description = "Create timer Function App, its Consumption plan, and required runtime Storage. Set false on subscriptions unable to provision them."
  default     = true
}
variable "run_schedule" {
  type        = string
  description = "Six-field UTC NCRONTAB expression (for example every 6 hours)."
  default     = "0 0 */6 * * *"
}
