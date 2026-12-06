
resource "aws_security_group" "techops" {
  name        = "launch-wizard-4"
  description = "launch-wizard-4 created 2026-11-23T11:17:47.768Z"
  vpc_id      = "vpc-01abf2c1a52d83dcd"

  lifecycle {
    prevent_destroy = true
  }
}

# HTTP
resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.techops.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

# HTTPS
resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.techops.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# Outbound traffic
resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.techops.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}
